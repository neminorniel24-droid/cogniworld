// Forecast the change over two simulation steps. Recursive least squares
// starts with a ridge prior and consumes each training pair once, in time order.
export const minimumPairs = 16;
const labels = ['Recent energy trend', 'Food per decision', 'Energy change per decision',
  'Neural activation', 'Movement fraction', 'Refills per resident'];
const dot = (a,b) => a.reduce((sum,x,i)=>sum+x*b[i],0);

function features(previous,row) {
  if (!previous || row.step-previous.step!==2 || !(row.residents>0) || !(row.decisions>0)) return null;
  if (![previous.energy, row.energy, row.food, row.energy_change, row.activation,
        row.moved_pct, row.slots_refilled, previous.slots_refilled, row.residents].every(Number.isFinite)) return null;
  const refill=row.slots_refilled-previous.slots_refilled;
  if(refill<0) return null;
  return [1, row.energy-previous.energy, row.food, row.energy_change,
          row.activation, row.moved_pct/100, refill/row.residents];
}

export function forecast(history) {
  const rows=history.slice(-120);
  const size=labels.length+1;
  const weights=Array(size).fill(0);
  const means=Array(size).fill(0);
  const inverse=Array.from({length:size},(_,i)=>Array.from({length:size},(_,j)=>Number(i===j)));
  let pairs=0, scored=0, error=0, persistenceError=0;

  for(let i=1;i+1<rows.length;i++){
    const row=rows[i], next=rows[i+1];
    const x=features(rows[i-1],row);
    if(!x || next.step-row.step!==2 || !Number.isFinite(next.energy)) continue;
    const prediction=dot(weights,x);
    const observed=next.energy-row.energy;
    // Score before updating the weights with the outcome.
    if(pairs>=minimumPairs){
      error+=Math.abs(next.energy-Math.max(0,row.energy+prediction));
      persistenceError+=Math.abs(observed);
      scored++;
    }
    const projected=inverse.map(values=>dot(values,x));
    const denominator=1+dot(x,projected);
    pairs++;
    for(let j=0;j<size;j++){
      means[j]+=(x[j]-means[j])/pairs;
      weights[j]+=projected[j]*(observed-prediction)/denominator;
      for(let k=0;k<size;k++) inverse[j][k]-=projected[j]*projected[k]/denominator;
    }
  }
  const latest=rows.at(-1);
  const x=latest && features(rows.at(-2),latest);
  const result={pairs,scored,mae:scored?error/scored:null,baseline:scored?persistenceError/scored:null};
  if (!x || pairs<minimumPairs) return {...result,ready:false,hasInputs:Boolean(x)};
  const estimate=Math.max(0,latest.energy+dot(weights,x));
  const signals=labels.map((label,i)=>({label,impact:weights[i+1]*(x[i+1]-means[i+1])}))
    .sort((a,b)=>Math.abs(b.impact)-Math.abs(a.impact));
  return {...result,ready:true,step:latest.step+2,estimate,delta:estimate-latest.energy,signals};
}

export function observation(question,frame) {
  const {summary,samples}=frame;
  if(question==='habitat'){
    const valid=Object.entries(summary.habitats).filter(([,v])=>v.decisions>0 && Number.isFinite(v.food));
    if(!valid.length)return 'Waiting for habitat decisions.';
    const best=Math.max(...valid.map(([,v])=>v.food));
    const names=valid.filter(([,v])=>v.food===best).map(([name,v])=>name+' ('+v.decisions+' decisions)');
    return names.join(', ')+' · highest observed food per decision, '+best.toFixed(3)+' units in this snapshot.';
  }
  if(question==='turnover'){
    const first=samples[0], last=samples.at(-1);
    if(!first || first.step===last.step)return 'Waiting for a second snapshot.';
    return 'From step '+first.step+' to '+last.step+', the resident count went from '+first.residents+' to '+last.residents+'. Reproduction refilled '+(last.slots_refilled-first.slots_refilled)+' slots during that interval.';
  }
  const pairs=Object.entries(summary.goals);
  if(!pairs.length)return 'Waiting for resident goals.';
  const best=Math.max(...pairs.map(([,n])=>n));
  return 'Most frequent goal in this snapshot · '+pairs.filter(([,n])=>n===best).map(([k])=>k).join(', ')+' ('+best+' of '+summary.totals.residents+' residents per goal).';
}
