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
    return invoiceLines($original)===invoiceLines($items);
}
function invoiceLines(array $rows): array {
    return array_values(array_map(static fn(array $r)=>[$r['id'],$r['supplierName'],$r['supplierSku'],$r['quantity'],$r['unit'],$r['unitPriceKopecks']],
            array_filter($rows,static fn(array $r)=>$r['status']==='matched')));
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
    $lead=$row['dispatchLead']??legacyLead($row['shippingEta']??null);
    $lead['delay']=null;
    return $lead;
}
function validatedLead(mixed $lead, int $id): array {
    if(!is_array($lead))fail(422,"Строка $id: проверьте срок отгрузки.");
    $min=$lead['min']??null;$max=$lead['max']??null;
    $note=clean($lead['note']??'',160);
    foreach([$min,$max] as $n)if($n!==null&&(!is_int($n)||$n<0||$n>365))fail(422,"Строка $id: срок задаётся целыми рабочими днями от 0 до 365.");
    if(($min===null)!==($max===null)||($min!==null&&$max<$min))
        fail(422,"Строка $id: заполните обе границы срока.");
    return ['min'=>$min,'max'=>$max,'delay'=>null,'note'=>$note];
}
function leadLabel(array $lead): ?string {
    if($lead['min']===null)return null;
    $range=$lead['min']===$lead['max']?(string)$lead['min']:$lead['min'].'–'.$lead['max'];
    return $range.' раб. дн. после оплаты';
}
function allowedStages(array $row, bool $matches): array {
    $current=$row['stage'];
    if($row['payment']==='paid')return [$current];
    return match($current){
        'received'=>['received','matching'],
        'matching'=>['received','matching','review'],
        'review'=>['matching','review'],
        'invoice'=>['review','invoice'],
    };
}
function view(bool $seller, ?array $r=null): array {
    $orig=source();
    $r??=cabinetRow();
    $items=$r['items'];
    $matches=invoiceMatches($orig['items'],$items);
    $approved=($items[0]['buyerApproved']??null)===approvalSignature($items);
    foreach($items as &$stored)unset($stored['buyerApproved']);
    unset($stored);
    foreach($items as $i=>&$item){
        $item['requestedQuantity']=$orig['items'][$i]['quantity'];
        $item['offeredQuantity']=$item['status']==='matched'?$item['quantity']:null;
        $item['dispatchLead']=leadFrom($item);
        $item['shippingEta']=leadLabel($item['dispatchLead']);
    }
    unset($item);
    if($r['stage']==='received'){
        $items=array_map(static fn(array $i)=>[
            'id'=>$i['id'],'clientName'=>$i['clientName'],'quantity'=>$i['quantity'],
            'requestedQuantity'=>$i['quantity'],'unit'=>$i['unit'],'status'=>'pending',
        ],$orig['items']);
    }
    $total=0;$matched=0;
    foreach($items as $item)if($item['status']==='matched'){$total+=$item['lineTotalKopecks'];$matched++;}
    return ['number'=>$orig['number'],'payer'=>$orig['payer'],'invoice'=>$matches?$orig['invoice']:['number'=>'ДЕМО-'.$orig['number'].'-'.substr(hash('sha256',json_encode(invoiceLines($items),JSON_THROW_ON_ERROR)),0,8)],'currency'=>'RUB',
        'items'=>$items,'totalKopecks'=>$total,'processedCount'=>$matched,'totalCount'=>count($items),
        'paymentStatus'=>$r['payment'],'currentStage'=>$r['stage'],'revision'=>(int)$r['revision'],'updatedAt'=>$r['updated_at'],
        'invoiceAvailable'=>$r['stage']===DEFAULT_STAGE,'buyerApproved'=>$approved,
        'canApprove'=>$r['stage']==='review'&&$matched>0&&!$approved,
        ...($seller?['allowedStages'=>allowedStages($r,$matches),'matchesOriginalInvoice'=>$matches,'canIssueInvoice'=>$r['stage']==='review'&&$matched>0&&$approved]:[])];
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
    if($saved['stage']==='received'){
        if(!in_array($stage,['received','matching'],true)||$payment!=='unpaid')fail(422,'Сначала начните подбор товаров.');
        $items=$saved['items'];unset($items[0]['buyerApproved']);
        return persistOrder($saved,$stage,$items,'unpaid');
    }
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
        if($stage!==DEFAULT_STAGE||approvalSignature($saved['items'])!==approvalSignature($items))
            fail(422,'Сначала отдельно снимите учебную отметку оплаты, не меняя этап и позиции счёта.');
    }
    if($stage===DEFAULT_STAGE&&approvalSignature($saved['items'])!==approvalSignature($items)){
        if($saved['stage']!==DEFAULT_STAGE||($input['reviseInvoice']??false)!==true||$payment==='paid')
            fail(422,'Исходный счёт не совпадает с предложением. Оставьте заявку на проверке.');
        $stage='review';
    }
    if(!in_array($stage,allowedStages($saved,$matches),true))fail(422,'Переход недоступен с текущего этапа.');
    if($payment==='paid'&&($saved['stage']!==DEFAULT_STAGE||$stage!==DEFAULT_STAGE))
        fail(422,'Сначала выставьте счёт, затем отдельно отметьте оплату.');
    if(in_array($stage,['review','invoice'],true)&&in_array($saved['stage'],['review','invoice'],true)
        &&($saved['items'][0]['buyerApproved']??null)===approvalSignature($items))
        $items[0]['buyerApproved']=$saved['items'][0]['buyerApproved'];
    return persistOrder($saved,$stage,$items,$payment);
}
function approvalSignature(array $items): string {
    $lead=[];
    foreach($items as $item)if($item['status']==='matched'){
        $d=leadFrom($item);$lead[]=[$d['min'],$d['max'],$d['note']];
    }
    return hash('sha256',json_encode([invoiceLines($items),$lead],JSON_THROW_ON_ERROR));
}
function approveOffer(array $input): array {
    $row=cabinetRow();
    if(($input['revision']??null)!==(int)$row['revision'])fail(409,'Предложение обновилось. Проверьте новые позиции перед согласованием.');
    if(!view(false,$row)['canApprove'])fail(422,'Согласование сейчас недоступно.');
    $items=$row['items'];$items[0]['buyerApproved']=approvalSignature($items);
    return persistOrder($row,'review',$items,$row['payment'],false);
}
function persistOrder(array $saved,string $stage,array $items,string $payment,bool $seller=true): array {
    $revision=(int)$saved['revision'];
    $now=gmdate('c');
    $q=db()->prepare('UPDATE cabinet SET revision=revision+1,stage=?,items=?,payment=?,updated_at=? WHERE id=1 AND revision=?');
    $q->execute([$stage,json_encode($items,JSON_UNESCAPED_UNICODE|JSON_THROW_ON_ERROR),$payment,$now,$revision]);
    if(!$q->rowCount())fail(409,'Заявка уже изменена в другой вкладке. Загрузите свежую версию.');
    return view($seller,['revision'=>$revision+1,'stage'=>$stage,'items'=>$items,'payment'=>$payment,'updated_at'=>$now]);
}
function issueInvoice(array $input): array {
    $saved=cabinetRow();
    if(($input['revision']??null)!==(int)$saved['revision'])fail(409,'Заявка изменилась. Загрузите свежую версию.');
    $order=view(true,$saved);
    if(!$order['canIssueInvoice'])fail(422,'Сначала покупатель должен согласовать актуальное предложение.');
    if(!$order['matchesOriginalInvoice'])renderInvoice($order);
    $now=gmdate('c');
    $q=db()->prepare("UPDATE cabinet SET stage='invoice',revision=revision+1,updated_at=? WHERE id=1 AND revision=? AND stage='review'");
    $q->execute([$now,$saved['revision']]);
    if(!$q->rowCount())fail(409,'Заявка изменилась. Загрузите свежую версию.');
    $saved['stage']=DEFAULT_STAGE;$saved['revision']++;$saved['updated_at']=$now;
    return view(true,$saved);
}
function invoiceMoney(int $k): string {
    return number_format(intdiv($k,100),0,',',' ').','.str_pad((string)($k%100),2,'0',STR_PAD_LEFT).' руб.';
}
// GD renders Cyrillic with a local font. Embed each rendered page in the PDF.
function renderInvoice(array $order): string {
    // The reference uses Arial; Nimbus Sans is a metric-compatible local substitute.
    $font=null;$bold=null;
    foreach(['/usr/share/fonts/urw-base35','/usr/share/fonts/opentype/urw-base35'] as $dir){
        if(is_readable($dir.'/NimbusSans-Regular.otf')&&is_readable($dir.'/NimbusSans-Bold.otf')){
            $font=$dir.'/NimbusSans-Regular.otf';$bold=$dir.'/NimbusSans-Bold.otf';break;
        }
    }
    if(!$font||!function_exists('imagettftext'))throw new RuntimeException('Nimbus Sans or PHP GD unavailable');
    $items=array_values(array_filter($order['items'],static fn($i)=>$i['status']==='matched'));
    $width=static function(int $size,string $text,string $face): int {
        $box=imagettfbbox($size,0,$face,$text);
        return $box[2]-$box[0];
    };
    $wrap=static function(string $text,int $max,int $size)use($width,$font):array {
        $lines=[];$line='';
        foreach(preg_split('/\s+/u',trim($text),-1,PREG_SPLIT_NO_EMPTY) as $word){
            $next=$line===''?$word:$line.' '.$word;
            if($width($size,$next,$font)<=$max){$line=$next;continue;}
            if($line!==''){$lines[]=$line;$line='';}
            foreach(preg_split('//u',$word,-1,PREG_SPLIT_NO_EMPTY) as $char){
                if($line!==''&&$width($size,$line.$char,$font)>$max){$lines[]=$line;$line='';}
                $line.=$char;
            }
        }
        if($line!=='')$lines[]=$line;
        return $lines;
    };
    $pages=[[]];$pageHeight=0;
    foreach($items as $item){
        $names=$wrap($item['supplierName'],487,13);
        $height=56+(count($names)-1)*23;
        if($pageHeight+$height>780){$pages[]=[];$pageHeight=0;}
        $pages[array_key_last($pages)][]=[$item,$names,$height];
        $pageHeight+=$height;
    }
    $money=static fn(int $k):string=>substr(invoiceMoney($k),0,-strlen(' руб.'));
    $obj=[1=>'<< /Type /Catalog /Pages 2 0 R >>'];$kids=[];
    foreach($pages as $page=>$rows){
        $im=imagecreatetruecolor(2480,3508);
        $white=imagecolorallocate($im,255,255,255);$ink=imagecolorallocate($im,24,43,69);
        $rule=imagecolorallocate($im,207,217,231);$header=imagecolorallocate($im,232,237,243);
        $amber=imagecolorallocate($im,253,242,216);$amberBorder=imagecolorallocate($im,242,173,77);
        $muted=imagecolorallocate($im,104,125,151);
        imagefill($im,0,0,$white);
        $write=static function(int $size,int $x,int $y,string $s,bool $strong=false,bool $right=false,?int $color=null)use($im,$font,$bold,$ink,$width):void {
            $face=$strong?$bold:$font;
            if($right)$x-=$width($size,$s,$face);
            imagettftext($im,$size*2,0,$x*2,$y*2,$color??$ink,$face,$s);
        };
        $write(33,100,129,'УЧЕБНЫЙ СЧЁТ',true);
        $write(14,100,171,$order['invoice']['number'].' / Заявка №'.$order['number'],true);
        imagefilledrectangle($im,176,406,2304,548,$amber);
        imagerectangle($im,176,406,2304,548,$amberBorder);
        $write(14,108,244,'ВЫМЫШЛЕННЫЕ ДАННЫЕ. НЕ ДЛЯ РЕАЛЬНЫХ ПЛАТЕЖЕЙ.',true);
        $write(14,100,323,'Поставщик: ООО Учебный поставщик (вымышленная организация).');
        $write(14,100,350,'Плательщик: '.$order['payer']['name']);
        $write(14,100,377,'Тестовые ИНН '.$order['payer']['inn'].' / КПП '.$order['payer']['kpp']);
        $write(14,100,404,$order['payer']['address'].' / '.$order['payer']['email']);
        $write(14,100,431,'Банковские реквизиты не указаны: документ учебный.');
        imagefilledrectangle($im,176,938,2304,1056,$header);
        foreach([[103,'№'],[151,'Товар поставщика'],[660,'Кол-во'],[758,'Цена, руб.'],[940,'Сумма, руб.']] as [$x,$title])
            $write(14,$x,505,$title,true);
        $y=528;
        foreach($rows as [$item,$names,$height]){
            $baseline=$y+34;
            $write(13,103,$baseline,(string)$item['id']);
            foreach($names as $n=>$name)$write(13,151,$baseline+$n*23,$name);
            $write(13,660,$baseline,$item['quantity'].' '.$item['unit']);
            $write(13,758,$baseline,$money($item['unitPriceKopecks']));
            $write(13,940,$baseline,$money($item['lineTotalKopecks']));
            $y+=$height;imageline($im,176,$y*2,2304,$y*2,$rule);
        }
        if($page===count($pages)-1){
            $write(27,1139,$y+67,'Итого к оплате: '.invoiceMoney($order['totalKopecks']),true,true);
            $write(13,100,$y+96,'Учебная сумма; отдельное начисление НДС не предусмотрено.');
            $pending=array_values(array_filter($order['items'],static fn($i)=>$i['status']!=='matched'));
            $notes=[];
            if(count($pending)===1){$i=$pending[0];$notes[]='Позиция '.$i['id'].': '.$i['clientName'].', '.$i['quantity'].' '.$i['unit'].' — ожидает подбора, в счёт не включена.';}
            elseif(count($pending)>1)$notes[]='Ожидают подбора и не включены в счёт позиции: '.implode(', ',array_column($pending,'id')).'.';
            $notes[]='Включено подобранных позиций: '.count($items).' из '.$order['totalCount'].'. Сроки отгрузки указаны в кабинете покупателя.';
            $noteY=$y+145;
            foreach($notes as $note){
                foreach($wrap($note,1040,13) as $line){$write(13,100,$noteY,$line);$noteY+=23;}
                $noteY+=12;
            }
        }
        $write(13,88,1701,'Учебный документ / Вымышленные реквизиты / Не для реальных платежей',false,false,$muted);
        $write(13,1152,1701,(string)($page+1),false,true,$muted);
        ob_start();imagejpeg($im,null,93);$jpeg=ob_get_clean();
        if(!is_string($jpeg)||$jpeg==='')throw new RuntimeException('Invoice page rendering failed');
        $id=3+$page*3;$img=$id+1;$stream=$id+2;$kids[]="$id 0 R";
        $obj[$id]="<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /P $img 0 R >> >> /Contents $stream 0 R >>";
        $obj[$img]='<< /Type /XObject /Subtype /Image /Width 2480 /Height 3508 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length '.strlen($jpeg)." >>\nstream\n".$jpeg."\nendstream";
        $cmd="q 595 0 0 842 0 0 cm /P Do Q\n";
        $obj[$stream]='<< /Length '.strlen($cmd)." >>\nstream\n".$cmd."endstream";
    }
    $obj[2]='<< /Type /Pages /Count '.count($kids).' /Kids ['.implode(' ',$kids).'] >>';
    ksort($obj);$pdf="%PDF-1.4\n";$offset=[0];
    foreach($obj as $id=>$item){$offset[$id]=strlen($pdf);$pdf.="$id 0 obj\n$item\nendobj\n";}
    $xref=strlen($pdf);$length=count($offset);$pdf.="xref\n0 $length\n0000000000 65535 f \n";
    foreach(array_slice($offset,1) as $byte)$pdf.=sprintf("%010d 00000 n \n",$byte);
    return $pdf."trailer\n<< /Size $length /Root 1 0 R >>\nstartxref\n$xref\n%%EOF\n";
}

try {
    $action=$_GET['action']??'order';
    $method=$_SERVER['REQUEST_METHOD']??'GET';
    if($method==='GET'&&$action==='order')reply(200,['order'=>view(false)]);
    if($method==='GET'&&$action==='invoice'){
        $saved=cabinetRow();
        $order=view(false,$saved);
        if(!$order['invoiceAvailable'])fail(404,'Актуальный счёт пока не выставлен.');
        $pdf=invoiceMatches(source()['items'],$saved['items'])
            ?file_get_contents(__DIR__.'/../materials/invoice-demo.pdf'):renderInvoice($order);
        if(!is_string($pdf)||$pdf==='')throw new RuntimeException('Empty invoice PDF');
        header('Content-Type: application/pdf');
        header('Content-Disposition: attachment; filename="invoice-demo.pdf"');
        echo $pdf;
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
    if($action==='approve')reply(200,['order'=>approveOffer($payload)]);
    if(!signedIn())fail(401,'Войдите как продавец.');
    if($action==='logout'){
        $_SESSION=[];session_regenerate_id(true);
        reply(200,['signedIn'=>false]);
    }
    if($action==='save')reply(200,['order'=>saveOrder($payload)]);
    if($action==='issue')reply(200,['order'=>issueInvoice($payload)]);
    fail(404,'Операция неизвестна.');
} catch(Throwable $e) {
    error_log('Q2DM4: '.$e->getMessage());
    fail(500,'Кабинет временно недоступен.');
}
