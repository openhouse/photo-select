import { test, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { digest } from '../src/core/anthropic.js';
import { renderSurrogate } from '../src/imagePreprocessor.js';
import { prepareItem } from '../src/pair/inputs.js';
import { generation } from '../src/finder/working.js';
import { restoreReviewCopy, readReviewCopy } from '../src/pair/reviewCopy.js';
let root;
afterEach(()=>{if(root)fs.rmSync(root,{recursive:true,force:true});});
async function fixture(){
  root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'pair-review-')));
  const filename='a.jpg', id=digest(filename), ids=[id], originalHash=digest('broken');
  const file=path.join(root,filename);
  fs.writeFileSync(file,'broken');
  const copy=await sharp({create:{width:8,height:6,channels:3,background:'green'}}).jpeg().toBuffer();
  const hash=digest(copy), processed=await renderSurrogate(copy);
  const m={plan:digest('plan'),id,ids,index:0,hash,originalHash,preparedHash:digest(processed),
    preparedBytes:processed.length,hashes:[digest('luna'),digest('meta')]};
  fs.writeFileSync(path.join(root,'review-'+digest(m)+'.json'),JSON.stringify(m),{mode:0o600});
  const alternate=path.join(root,'review-'+hash+'.jpg');
  fs.writeFileSync(alternate,copy,{mode:0o600});
  const g={ids,legacy:'fresh',hashes:null,imageHold:{group:1,ids,errors:[{id}]}};
  const item={id,filename,hash:originalHash,filingStamp:generation(file),location:'source',people:['X']};
  const doc={digest:m.plan,plan:{inv:{items:[item],level:1},groups:[g],root,pilot:[]}};
  return {doc,g,item,m,file,alternate};
}
test('review rendition changes only working pixels, verifies original and both reader requests',async()=>{
  const {doc,g,item,m,alternate}=await fixture();
  restoreReviewCopy(doc,new Map(),digest(m));
  expect(g.imageHold).toBeUndefined();
  expect(g.hashes).toEqual(m.hashes);
  expect(item.hash).toBe(m.originalHash);
  expect(item.reviewCopy).toEqual({hash:m.hash,path:alternate});
  fs.mkdirSync(root+'/active');
  const p=root+'/active/a.jpg';
  fs.copyFileSync(alternate,p);
  const active={...item,path:p,stamp:generation(p),originalHash:item.hash,hash:m.hash};
  const opts={sourceDir:root,basis:'catch-up',pilotFirst:true};
  expect((await prepareItem(active,opts)).people).toEqual(['X']);
  await expect(prepareItem({...active,originalHash:m.hash},opts)).rejects.toThrow(/Filing differs/);
});
test('review cannot override other attempts, a changed hold, or a different file',async()=>{
  const {doc,g,m,alternate}=await fixture();
  expect(()=>restoreReviewCopy(doc,new Map([['1-0',{}]]),digest(m))).toThrow();
  g.imageHold.errors[0].id=digest('other');
  expect(()=>restoreReviewCopy(doc,new Map(),digest(m))).toThrow();
  fs.writeFileSync(alternate,'changed');
  expect(()=>readReviewCopy(root,m.plan,digest(m))).toThrow();
});
