<?php
declare(strict_types=1);
if (PHP_SAPI!=='cli'||$argc!==3) exit(1);
[$script,$state,$origin]=$argv;
if(!in_array($origin,['https://dpai.ru','http://127.0.0.1:8080'],true))exit(1);
umask(0077);
if(!is_dir($state)&&!mkdir($state,0700,true))exit(1);
if(is_link($state)||file_exists($state.'/cabinet.sqlite')||file_exists($state.'/config.json'))exit(2);
$data=json_decode(file_get_contents(__DIR__.'/../materials/order.json'),true,32,JSON_THROW_ON_ERROR);
$db=new PDO('sqlite:'.$state.'/cabinet.sqlite',null,null,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]);
$db->exec("CREATE TABLE cabinet(id INTEGER PRIMARY KEY,revision INTEGER NOT NULL,stage TEXT NOT NULL,items TEXT NOT NULL,payment TEXT NOT NULL,updated_at TEXT);
CREATE TABLE attempts(k TEXT NOT NULL,bucket INTEGER NOT NULL,n INTEGER NOT NULL,PRIMARY KEY(k,bucket));");
$s=$db->prepare('INSERT INTO cabinet VALUES (1,1,?,?,?,NULL)');
$s->execute(['invoice',json_encode($data['items'],JSON_UNESCAPED_UNICODE|JSON_THROW_ON_ERROR),'unpaid']);
$password=bin2hex(random_bytes(14));
file_put_contents($state.'/config.json',json_encode(['origin'=>$origin,'passwordHash'=>password_hash($password,PASSWORD_DEFAULT)],JSON_THROW_ON_ERROR),LOCK_EX);
echo $password.PHP_EOL;
