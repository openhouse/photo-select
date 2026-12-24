import {it,expect,vi,afterEach} from 'vitest';
import {labelPolicy} from '../src/selectionPeople.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
afterEach(()=>{vi.unstubAllEnvs();vi.resetModules();});
it.each(['passthrough','canonicalize'])('counts repeated names on separate photos under %s',async policy=>{
  vi.stubEnv('PHOTO_SELECT_IDENTITY_POLICY',policy);
  const {finalizeCurators}=await import('../src/core/finalizeCurators.js');
  const labels=policy==='canonicalize'?['Alex (Guest)','Alex Guest']:['Alex Guest','Alex Guest'];
  const photo={people:labels};
  expect(finalizeCurators([],[photo]).added).toEqual([]);
  expect(finalizeCurators([],[photo,{people:['Alex Guest']}]).added).toEqual(['Alex Guest']);
});
it('deduplicates exact aliases and rejects a rule which recreates an excluded or placeholder label',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'ps-policy-'));
  try {
    const file=path.join(dir,'policy.json');
    const rules=async aliases=>{await fs.writeFile(file,JSON.stringify({exclude:['Provisional'],aliases}),{mode:0o600});return labelPolicy(file);};
    const a=await rules({'Earlier':'Revised'});
    expect(a.apply(['Provisional','Earlier','Revised','Unchanged'])).toEqual(['Revised','Unchanged']);
    await expect(rules({Earlier:'Provisional'})).rejects.toThrow();
    await expect(rules({Earlier:'Unknown'})).rejects.toThrow();
  } finally {await fs.rm(dir,{recursive:true,force:true});}
});
