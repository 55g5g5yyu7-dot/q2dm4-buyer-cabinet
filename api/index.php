<?php
declare(strict_types=1);

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');
ini_set('display_errors', '0');
const STAGES = ['received','matching','review','invoice'];
const DEFAULT_STAGE = 'invoice';

function reply(int $code, array $data): never {
    http_response_code($code);
    echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR);
    exit;
}
function fail(int $code, string $message): never { reply($code,['error'=>$message]); }
function source(): array {
    return json_decode(file_get_contents(__DIR__.'/../materials/order.json'), true, 32, JSON_THROW_ON_ERROR);
}
function config(): array {
    static $cfg;
    if ($cfg !== null) return $cfg;
    $base=getenv('Q2DM4_STATE') ?: dirname(__DIR__, 4).'/q2dm4-private';
    if (!is_file($base.'/config.json')) throw new RuntimeException('Missing local configuration');
    $cfg=json_decode(file_get_contents($base.'/config.json'), true, 8, JSON_THROW_ON_ERROR);
    $cfg['db']=$base.'/cabinet.sqlite';
    return $cfg;
}
function db(): PDO {
    static $db;
    if ($db !== null)return $db;
    $path=config()['db'];
    if(!is_file($path))throw new RuntimeException('Database has not been initialized');
    $db=new PDO('sqlite:'.$path,null,null,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION,PDO::ATTR_DEFAULT_FETCH_MODE=>PDO::FETCH_ASSOC]);
    $db->exec('PRAGMA busy_timeout=4000');
    return $db;
}
function session(): void {
    if(session_status()===PHP_SESSION_ACTIVE)return;
    ini_set('session.use_strict_mode','1');
    ini_set('session.use_only_cookies','1');
    session_name('Q2DM4SELLER');
    $secure=!(PHP_SAPI==='cli-server' && config()['origin']==='http://127.0.0.1:8080');
    session_set_cookie_params(['path'=>PHP_SAPI==='cli-server'?'/':'/q2dm4/','secure'=>$secure,'httponly'=>true,'samesite'=>'Strict']);
    session_start();
    $_SESSION['csrf']??=bin2hex(random_bytes(32));
}
function signedIn(): bool {
    return ($_SESSION['seller']??false)===true && (int)($_SESSION['expires']??0)>time();
}
function body(): array {
    if(!str_starts_with($_SERVER['CONTENT_TYPE']??'','application/json'))fail(415,'Ожидается JSON.');
    $raw=file_get_contents('php://input',false,null,0,24577);
    if(!is_string($raw)||strlen($raw)>24576)fail(413,'Слишком большой запрос.');
    try{$data=json_decode($raw,true,24,JSON_THROW_ON_ERROR);}
    catch(JsonException){fail(400,'Не удалось прочитать данные.');}
    if(!is_array($data))fail(400,'Не удалось прочитать данные.');
    return $data;
}
function verifyWrite(): void {
    if(($_SERVER['HTTP_ORIGIN']??'')!==config()['origin']||
       !hash_equals($_SESSION['csrf'],$_SERVER['HTTP_X_CSRF_TOKEN']??''))fail(403,'Обновите страницу и попробуйте снова.');
}
function throttle(): void {
    $bucket=intdiv(time(),600);
    $key=hash('sha256',$_SERVER['REMOTE_ADDR']??'unknown');
    $purge=db()->prepare('DELETE FROM attempts WHERE bucket < ?');$purge->execute([$bucket-2]);
    $s=db()->prepare('INSERT INTO attempts(k,bucket,n) VALUES(?,?,1) ON CONFLICT(k,bucket) DO UPDATE SET n=n+1 RETURNING n');
    $s->execute([$key,$bucket]);
    if((int)$s->fetchColumn()>8)fail(429,'Слишком много попыток. Попробуйте через несколько минут.');
}
function cabinetRow(): array {
    $s=db()->query('SELECT revision,stage,items,payment,updated_at FROM cabinet WHERE id=1');
    $r=$s->fetch();
    if(!$r)throw new RuntimeException('No demo row');
    $r['items']=json_decode($r['items'],true,24,JSON_THROW_ON_ERROR);
    return $r;
}
function invoiceMatches(array $original,array $items): bool {
    // Compare only the invoice-bearing rows; ETA isn't present in the PDF.
    $reduce=static function(array $rows): array {
        return array_values(array_map(static fn(array $r)=>[$r['id'],$r['supplierName'],$r['supplierSku'],$r['quantity'],$r['unit'],$r['unitPriceKopecks']],
            array_filter($rows,static fn(array $r)=>$r['status']==='matched')));
    };
    return $reduce($original)===$reduce($items);
}
// Only known fixture phrases become numbers. Existing custom text is retained as a note.
function legacyLead(?string $text): array {
    return match ($text) {
        '2-3 рабочих дня после оплаты' => ['min'=>2,'max'=>3,'delay'=>null,'note'=>''],
        '5-7 рабочих дней после оплаты' => ['min'=>5,'max'=>7,'delay'=>null,'note'=>''],
        default => ['min'=>null,'max'=>null,'delay'=>null,'note'=>$text??''],
    };
}
function leadFrom(array $row): array {
    return $row['dispatchLead']??legacyLead($row['shippingEta']??null);
}
function validatedLead(mixed $lead, int $id): array {
    if(!is_array($lead))fail(422,"Строка $id: проверьте срок отгрузки.");
    $min=$lead['min']??null;$max=$lead['max']??null;$delay=$lead['delay']??null;
    $note=clean($lead['note']??'',160);
    foreach([$min,$max,$delay] as $n)if($n!==null&&(!is_int($n)||$n<0||$n>365))fail(422,"Строка $id: срок задаётся целыми рабочими днями от 0 до 365.");
    if(($min===null)!==($max===null)||($min!==null&&$max<$min)||($delay!==null&&($max===null||$delay<=$max)))
        fail(422,"Строка $id: заполните обе границы срока. Задержка должна быть больше верхней границы.");
    return ['min'=>$min,'max'=>$max,'delay'=>$delay,'note'=>$note];
}
function leadLabel(array $lead): ?string {
    if($lead['min']===null)return null;
    $range=$lead['min']===$lead['max']?(string)$lead['min']:$lead['min'].'–'.$lead['max'];
    return $range.' раб. дн. после оплаты'.($lead['delay']===null?'':'; при задержке до '.$lead['delay'].' раб. дн.');
}
function allowedStages(array $row, bool $matches): array {
    $current=$row['stage'];
    if($row['payment']==='paid')return [$current];
    return match($current){
        'received'=>['received','matching'],
        'matching'=>['received','matching','review'],
        'review'=>['matching','review',...($matches?['invoice']:[])],
        'invoice'=>['review','invoice'],
    };
}
function view(bool $seller, ?array $r=null): array {
    $orig=source();
    $r??=cabinetRow();
    $items=$r['items'];
    $matches=invoiceMatches($orig['items'],$items);
    foreach($items as $i=>&$item){
        $item['requestedQuantity']=$orig['items'][$i]['quantity'];
        $item['offeredQuantity']=$item['status']==='matched'?$item['quantity']:null;
        $item['dispatchLead']=leadFrom($item);
        $item['shippingEta']=leadLabel($item['dispatchLead']);
    }
    unset($item);
    if(!$seller && in_array($r['stage'],['received','matching'],true)){
        $items=array_map(static fn(array $item)=>[
            'id'=>$item['id'],'clientName'=>$item['clientName'],'quantity'=>$item['requestedQuantity'],
            'requestedQuantity'=>$item['requestedQuantity'],'unit'=>$item['unit'],'status'=>'pending',
        ],$items);
    }
    $total=0;$matched=0;
    foreach($items as $item)if($item['status']==='matched'){$total+=$item['lineTotalKopecks'];$matched++;}
    return ['number'=>$orig['number'],'payer'=>$orig['payer'],'invoice'=>$orig['invoice'],'currency'=>'RUB',
        'items'=>$items,'totalKopecks'=>$total,'processedCount'=>$matched,'totalCount'=>count($items),
        'paymentStatus'=>$r['payment'],'currentStage'=>$r['stage'],'revision'=>(int)$r['revision'],'updatedAt'=>$r['updated_at'],
        'invoiceAvailable'=>$r['stage']===DEFAULT_STAGE&&$matches,
        ...($seller?['allowedStages'=>allowedStages($r,$matches),'matchesOriginalInvoice'=>$matches]:[])];
}
function clean(mixed $text,int $limit): string {
    if(!is_string($text))fail(422,'Проверьте текстовые поля.');
    $text=trim($text);
    if(mb_strlen($text)>$limit||preg_match('/[\x00-\x1F\x7F]/',$text))fail(422,'Проверьте длину и формат полей.');
    return $text;
}
function saveOrder(array $input): array {
    $original=source()['items'];
    $stage=$input['stage']??null;$payment=$input['payment']??null;$revision=$input['revision']??null;
    if(!in_array($stage,STAGES,true)||!in_array($payment,['unpaid','paid'],true)||!is_int($revision))fail(422,'Проверьте этап, оплату и версию заявки.');
    $saved=cabinetRow();
    if((int)$saved['revision']!==$revision)fail(409,'Заявка уже изменена в другой вкладке. Загрузите свежую версию.');
    $received=$input['items']??null;
    if(!is_array($received)||!array_is_list($received)||count($received)!==count($original))fail(422,'Сохраняйте все исходные строки заявки.');
    $items=[];
    foreach($received as $i=>$row){
        if(!is_array($row)||($row['id']??null)!==$original[$i]['id'])fail(422,'Проверьте порядок позиций.');
        $qty=$row['offeredQuantity']??$row['quantity']??$original[$i]['quantity'];
        if(!is_int($qty)||$qty<1||$qty>10000)fail(422,'Количество должно быть целым от 1 до 10 000.');
        $name=clean($row['supplierName']??'',200);
        $sku=clean($row['supplierSku']??'',48);
        $lead=array_key_exists('dispatchLead',$row)
            ?validatedLead($row['dispatchLead'],$row['id'])
            :leadFrom($saved['items'][$i]);
        $price=$row['unitPriceKopecks']??null;
        $provided=$name!=='';
        if($provided&&(!is_int($price)||$price<0||$price>100000000))fail(422,'Для подобранной позиции укажите цену.');
        if(!$provided && ($price!==null||$sku!==''||$lead['min']!==null||$lead['note']!==''))fail(422,'Укажите товар или очистите цену, артикул и срок.');
        if(!$provided)$qty=$original[$i]['quantity'];
        $item=['id'=>$row['id'],'clientName'=>$original[$i]['clientName'],'supplierName'=>$provided?$name:null,'supplierSku'=>$sku!==''?$sku:null,
            'quantity'=>$qty,'unit'=>$original[$i]['unit'],'unitPriceKopecks'=>$provided?$price:null,
            'lineTotalKopecks'=>$provided?$qty*$price:null,'shippingEta'=>leadLabel($lead),'dispatchLead'=>$lead,'status'=>$provided?'matched':'pending'];
        $items[]=$item;
    }
    $matches=invoiceMatches($original,$items);
    if($saved['payment']==='paid'){
        if($stage!==DEFAULT_STAGE||!invoiceMatches($saved['items'],$items))
            fail(422,'Сначала отдельно снимите учебную отметку оплаты, не меняя этап и позиции счёта.');
    }
    if($stage===DEFAULT_STAGE&&!$matches){
        if($saved['stage']!==DEFAULT_STAGE||($input['reviseInvoice']??false)!==true||$payment==='paid')
            fail(422,'Исходный счёт не совпадает с предложением. Оставьте заявку на проверке.');
        $stage='review';
    }
    if(!in_array($stage,allowedStages($saved,$matches),true))fail(422,'Переход недоступен с текущего этапа.');
    if($payment==='paid'&&($saved['stage']!==DEFAULT_STAGE||$stage!==DEFAULT_STAGE))
        fail(422,'Сначала выставьте счёт, затем отдельно отметьте оплату.');
    $now=gmdate('c');
    $q=db()->prepare('UPDATE cabinet SET revision=revision+1,stage=?,items=?,payment=?,updated_at=? WHERE id=1 AND revision=?');
    $q->execute([$stage,json_encode($items,JSON_UNESCAPED_UNICODE|JSON_THROW_ON_ERROR),$payment,$now,$revision]);
    if(!$q->rowCount())fail(409,'Заявка уже изменена в другой вкладке. Загрузите свежую версию.');
    return view(true,['revision'=>$revision+1,'stage'=>$stage,'items'=>$items,'payment'=>$payment,'updated_at'=>$now]);
}
try {
    $action=$_GET['action']??'order';
    $method=$_SERVER['REQUEST_METHOD']??'GET';
    if($method==='GET'&&$action==='order')reply(200,['order'=>view(false)]);
    if($method==='GET'&&$action==='invoice'){
        if(!view(false)['invoiceAvailable'])fail(404,'Актуальный счёт пока не выставлен.');
        header('Content-Type: application/pdf');
        header('Content-Disposition: attachment; filename="invoice-demo.pdf"');
        readfile(__DIR__.'/../materials/invoice-demo.pdf');
        exit;
    }
    session();
    if($method==='GET'&&$action==='session')reply(200,['signedIn'=>signedIn(),'csrf'=>$_SESSION['csrf']]);
    if($method==='GET'&&$action==='seller'){
        if(!signedIn())fail(401,'Войдите как продавец.');
        reply(200,['order'=>view(true)]);
    }
    if($method!=='POST')fail(405,'Метод не поддерживается.');
    verifyWrite();
    $payload=body();
    if($action==='login'){
        throttle();
        $password=$payload['password']??null;
        if(!is_string($password)||strlen($password)>72||!password_verify($password,config()['passwordHash']))fail(401,'Неверный пароль.');
        session_regenerate_id(true);
        $_SESSION=['seller'=>true,'expires'=>time()+7200,'csrf'=>bin2hex(random_bytes(32))];
        reply(200,['signedIn'=>true,'csrf'=>$_SESSION['csrf']]);
    }
    if(!signedIn())fail(401,'Войдите как продавец.');
    if($action==='logout'){
        $_SESSION=[];session_regenerate_id(true);
        reply(200,['signedIn'=>false]);
    }
    if($action==='save')reply(200,['order'=>saveOrder($payload)]);
    fail(404,'Операция неизвестна.');
} catch(Throwable $e) {
    error_log('Q2DM4: '.$e->getMessage());
    fail(500,'Кабинет временно недоступен.');
}
