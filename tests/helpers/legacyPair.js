import {buildGroup} from '../../src/pair/plan.js';
// Reconstruct pre-canonical synthetic groups from their inputs before their
// first test call. Never rewrite a stored plan or an existing receipt.
export async function legacyGroups(plan,text='') {
  const map=new Map(plan.inv.items.map(x=>[x.id,x]));
  for(const g of plan.groups){
    delete g.canonicalFilenames;
    delete g.filenameEdition;
    const pair=await buildGroup(g,map,text);
    g.hashes=[pair.luna.requestHash,pair.meta.requestHash];
  }
}
