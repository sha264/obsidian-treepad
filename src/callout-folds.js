// @ts-check
// Which callouts of a node were opened or folded in the tree, kept while the text of the node changes.

/**
 * A callout that can be folded, in a list in the order of the text (the outer ones first).
 * @typedef {{title: string, text: string, parent: number, folded?: boolean}} FoldedCallout
 * `text`: all of its text; `parent`: the place in the list of the one it stands in, or -1; `folded`: what was chosen
 * in the tree, if anything.
 */

/**
 * Carries what was chosen from the callouts before a change to those after it. Each is looked for among the ones in the
 * same callout as before: with the same text, else with the same title, else at the same place when none came or went.
 * @param {FoldedCallout[]} before @param {FoldedCallout[]} after Gets `folded`.
 */
export function carryFolds(before,after){
  /** @param {FoldedCallout[]} list @param {number} parent */
  const inside=(list,parent)=>list.flatMap((callout,at)=>callout.parent===parent?[at]:[]);
  /** @param {number} from @param {number} to */
  const carry=(from,to)=>{
    const old=inside(before,from), now=inside(after,to);
    /** @type {Map<number, number>} */
    const found=new Map();
    const left=()=>old.filter(at=>![...found.values()].includes(at));
    for(const same of [
      (/** @type {number} */ a,/** @type {number} */ b)=>before[a].text===after[b].text&&before[a].title===after[b].title,
      (/** @type {number} */ a,/** @type {number} */ b)=>before[a].title===after[b].title,
      (/** @type {number} */ a,/** @type {number} */ b)=>old.length===now.length&&old.indexOf(a)===now.indexOf(b)
    ])for(const at of now){
      if(found.has(at))continue;
      const match=left().find(each=>same(each,at));
      if(match!==undefined)found.set(at,match);
    }
    for(const [at,match] of found){
      if(before[match].folded!==undefined)after[at].folded=before[match].folded;
      carry(match,at);
    }
  };
  carry(-1,-1);
}
