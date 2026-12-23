import {EditError} from '../../src/engine.js';

/** One explicit recovery selection. Never infers the source note's state or substitutes a previous clipboard entry. */
export function createClipboardRecoveryAccess(store) {
  let state=null, reading=null, armed=null, review=null, running=false;
  function refresh() {
    if (reading) return reading;
    reading=Promise.resolve().then(()=>store.recovery()).then(
      pending=>{state=pending?.id??false;},()=>{state=null;}
    ).finally(()=>{reading=null;});
    return reading;
  }
  function cancel(){armed=null;review=null;}
  return {
    refresh,
    available:()=>Number.isSafeInteger(state),
    beginReview(key){cancel();review={key};return review;},
    isReviewing(token){return Boolean(token&&review===token);},
    dismissReview(token){if(review===token)review=null;},
    watchNote(key){if((review&&review.key!==key)||(armed&&armed.key!==key))cancel();},
    arm(token,id){
      if(review!==token||!token?.key||!Number.isSafeInteger(id))throw new EditError('clipboardUncertain');
      armed={id,key:token.key};
      review=null;
    },
    cancel,
    ticket(key){if(armed&&armed.key!==key){cancel();throw new EditError('pasteTargetChanged');}return armed;},
    async paste(ticket,current,apply){
      if(running)throw new EditError('clipboardBusy');
      running=true;
      try {
        return await store.exclusive(async()=>{
          const pending=await store.recovery();
          if(armed!==ticket||pending?.id!==ticket.id||!current())throw new EditError('clipboardUncertain');
          // The lock and in-flight flag prevent reuse while the persistent backup is still pending.
          if(!await apply(pending.entry))return false;
          if(armed===ticket)cancel();
          try { await store.finish(ticket.id,true); }
          catch { throw new EditError('internalClipboardRecoveryPending'); }
          return true;
        });
      } finally { running=false; await refresh(); }
    }
  };
}
