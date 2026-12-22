import {cpSync,writeFileSync} from 'node:fs';
for(const file of ['index.html','layout.json','Shibamata_Live','Shibamata_Live.wav']){
 cpSync('pae/'+file,'out/site/pae/'+file,{recursive:true});
}
writeFileSync('out/site/.nojekyll','');
