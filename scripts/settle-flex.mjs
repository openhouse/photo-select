import {readFile} from 'node:fs/promises';
import {settle} from '../src/providers/settleFlex.js';
const [file,expected,flag,...rest]=process.argv.slice(2);
if (!file || !/^[a-f0-9]{64}$/.test(expected) || (flag && flag!=='--apply') || rest.length)
  throw Error('Use node scripts/settle-flex.mjs PACKET SHA256 [--apply]');
const packet=JSON.parse(await readFile(file,'utf8'));
const status=await settle({packet,expected,apply:flag==='--apply',progress:console.log});
console.log(JSON.stringify(status));
