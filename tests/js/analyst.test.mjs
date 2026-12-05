import test from 'node:test';
import assert from 'node:assert/strict';
import { forecast, observation } from '../../web/analyst.mjs';

function series(length){
  return Array.from({length},(_,i)=>({step:2*i+1,energy:120-i,food:.1,
    slots_refilled:i,residents:20,decisions:18,moved_pct:42,activation:.4,energy_change:-.5}));
}

test('learns a downward trend and evaluates against persistence',()=>{
  const f=forecast(series(40));
  assert.ok(f.ready && Math.abs(f.estimate-80)<.05);
  assert.equal(f.step,81);
  assert.equal(f.scored,22);
  assert.ok(f.mae<f.baseline);
});

test('first scored outcome is predicted before fitting it',()=>{
  const rows=series(18);
  const prior=forecast(rows);
  assert.equal(prior.scored,0);
  rows.push({...series(19).at(-1),energy:1});
  const f=forecast(rows);
  assert.equal(f.scored,1);
  assert.ok(Math.abs(f.mae-Math.abs(prior.estimate-1))<1e-9);
});

test('waits for samples and skips missing decision inputs or gaps',()=>{
  assert.equal(forecast([]).ready,false);
  assert.equal(forecast(series(17)).ready,false);
  const rows=series(30);
  rows.at(-1).food=null;
  assert.equal(forecast(rows).ready,false);
  rows.at(-1).food=.2;
  rows.at(-1).step++;
  assert.equal(forecast(rows).ready,false);
});

test('constant series ties persistence and history is bounded',()=>{
  const rows=series(180).map(s=>({...s,energy:12}));
  const f=forecast(rows);
  assert.equal(f.estimate,12);
  assert.equal(f.mae,0);
  assert.equal(f.baseline,0);
  assert.equal(f.pairs,118);
});

test('habitat answers preserve ties and exclude absent readings',()=>{
  const v={decisions:3,food:.1};
  const answer=observation('habitat',{summary:{habitats:{Cave:v,River:v,Plains:{decisions:0,food:null}}}});
  assert.ok(answer.includes('Cave') && answer.includes('River') && !answer.includes('Plains'));
});
