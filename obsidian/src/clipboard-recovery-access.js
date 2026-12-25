// @ts-check
import {EditError} from '../../src/engine.js';

/**
 * @typedef {import('./internal-clipboard-store.js').BranchEntry} BranchEntry
 * @typedef {{recovery(): Promise<{id: number, entry: BranchEntry} | null>, finish(id: number, applied: boolean): Promise<void>,
 *   exclusive<T>(callback: () => Promise<T>): Promise<T>}} RecoveryStore
 * @typedef {{key: string | undefined}} ReviewToken
 * @typedef {{id: number, key: string}} RecoveryTicket
 */

/**
 * One explicit recovery selection. Never infers the source note's state or substitutes a previous clipboard entry.
 * @param {RecoveryStore} store
 */
export function createClipboardRecoveryAccess(store) {
  /** @type {number | false | null} */
  let state=null;
  /** @type {Promise<void> | null} */
  let reading=null;
  /** @type {RecoveryTicket | null} */
  let armed=null;
  /** @type {ReviewToken | null} */
  let review=null;
  let running=false;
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
    /** @param {string | undefined} key */
    beginReview(key){cancel();review={key};return review;},
    /** @param {ReviewToken | null | undefined} token */
    isReviewing(token){return Boolean(token&&review===token);},
    /** @param {ReviewToken} token */
    dismissReview(token){if(review===token)review=null;},
    /** @param {string | null} key */
    watchNote(key){if((review&&review.key!==key)||(armed&&armed.key!==key))cancel();},
    /** @param {ReviewToken} token @param {number} id */
    arm(token,id){
      if(review!==token||!token?.key||!Number.isSafeInteger(id))throw new EditError('clipboardUncertain');
      armed={id,key:token.key};
      review=null;
    },
    cancel,
    /** @param {string} key */
    ticket(key){if(armed&&armed.key!==key){cancel();throw new EditError('pasteTargetChanged');}return armed;},
    /**
     * @param {RecoveryTicket} ticket @param {() => boolean} current
     * @param {(entry: BranchEntry) => Promise<boolean> | boolean} apply
     * @returns {Promise<boolean>}
     */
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
