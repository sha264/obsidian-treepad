// Uses regular user-activated ClipboardItem writes. Buried representations stay unresolved
// until the existing strict Treepad Cut transaction has committed or been cancelled.
export function startDeferredCutWrite(clipboard, Item, representations) {
 if(!clipboard || typeof clipboard.write!=='function'||typeof Item!=='function'||!representations||
    typeof representations['text/plain']!=='string'||typeof representations['text/html']!=='string'){
  return {outcome:Promise.resolve('failed'),complete(){},cancel(){}};
 }
 let settle, completed=false, committed=false;
 const allowed=new Promise(resolve=>{settle=resolve});
 let outcome;
 try {
  const items=Object.fromEntries(Object.entries(representations).map(([type,value])=>{
   const blob=allowed.then(ok=>{
    if(!ok)throw new Error('Treepad cut was not committed');
    return new Blob([value],{type});
   });
   void blob.catch(()=>{});
   return [type,blob];
  }));
  outcome=Promise.resolve(clipboard.write([new Item(items)])).then(()=> committed ? 'succeeded' : 'failed',()=> 'failed');
 } catch { outcome=Promise.resolve('failed'); }
 const resolve=ok=>{if(!completed){completed=true;committed=ok;settle(ok);}};
 return {outcome,complete:()=>resolve(true),cancel:()=>resolve(false)};
}
