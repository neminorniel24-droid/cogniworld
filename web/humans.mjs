import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone } from 'three/addons/utils/SkeletonUtils.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const ASSETS = 'https://cdn.jsdelivr.net/gh/mrdoob/three.js@r160/examples/models/gltf/';
const dyes = [0xffffff, 0xd2eeff, 0xd6edba, 0xffcfac, 0xe3c4ef];
const shirts = [0x537e79, 0xb8794f, 0x6e7597, 0x97815e, 0x6a9270];
export function appearance(id) {
  let seed = Math.imul(id + 1, 2654435761) >>> 0;
  seed ^= seed >>> 16;
  seed >>>= 0;
  return { body: seed % 2, dye: (seed >>> 2) % dyes.length,
    height: 0.94 + ((seed >>> 8) % 14) / 100, width: 0.93 + ((seed >>> 16) % 16) / 100 };
}

// A single indexed mesh per silhouette keeps the overview affordable. The shader
// swings limbs around their joints, independently for each moving instance.
function silhouette(body) {
  const pieces = [];
  function oval(x,y,z,w,h,d,color,pivot=0,swing=0) {
    const g = new THREE.SphereGeometry(1,6,5);
    g.scale(w,h,d); g.translate(x,y,z);
    const n=g.attributes.position.count, tint=new THREE.Color(color);
    const colors=[], joints=[];
    for(let i=0;i<n;i++) { colors.push(tint.r,tint.g,tint.b); joints.push(pivot,swing); }
    g.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));
    g.setAttribute('joint',new THREE.Float32BufferAttribute(joints,2));
    pieces.push(g);
  }
  const shoulder=body ? .21 : .25;
  oval(0,1.04,0,shoulder,.30,.145,0xd2e1d8);
  oval(0,.76,0,body?.20:.18,.14,.14,0x424956);
  oval(0,1.46,0,.13,.17,.125,0xe7bc96);
  oval(0,1.55,-.015,.132,.103,.13,0x4e3930);
  if(body) oval(0,1.43,-.12,.098,.15,.07,0x4e3930);
  for(const side of [-1,1]) {
    oval(side*.104,.43,0,.085,.37,.093,0x525b68,.76,side);
    oval(side*.104,.09,.044,.09,.072,.14,0x292f32,.76,side);
    oval(side*shoulder,1.02,0,.075,.21,.082,0xc6d5cb,1.24,-side);
    oval(side*(shoulder+.012),.81,.014,.054,.12,.056,0xdbab84,1.24,-side);
  }
  const result=mergeGeometries(pieces);
  pieces.forEach(p=>p.dispose());
  return result;
}

export function createCrowd(scene,capacity) {
  const clock={value:0};
  const groups=[0,1].map(body=>{
    const geo=silhouette(body);
    const strides=new THREE.InstancedBufferAttribute(new Float32Array(capacity),1);
    geo.setAttribute('stride',strides);
    const mat=new THREE.MeshStandardMaterial({vertexColors:true,roughness:.85});
    mat.onBeforeCompile=shader=>{
      shader.uniforms.crowdTime=clock;
      shader.vertexShader='uniform float crowdTime; attribute vec2 joint; attribute float stride;\n'+shader.vertexShader;
      shader.vertexShader=shader.vertexShader.replace('#include <begin_vertex>',`
        #include <begin_vertex>
        float angle = joint.y*stride*.52*sin(crowdTime*8.0+instanceMatrix[3].x*.61);
        float dy=transformed.y-joint.x;
        transformed.y=joint.x+cos(angle)*dy-sin(angle)*transformed.z;
        transformed.z=sin(angle)*dy+cos(angle)*transformed.z;
      `);
    };
    const mesh=new THREE.InstancedMesh(geo,mat,capacity);
    mesh.count=0; mesh.frustumCulled=false;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.setColorAt(0,new THREE.Color());
    scene.add(mesh);
    return {mesh,strides};
  });
  return {groups,clock};
}

const loader=new GLTFLoader();
let library;
function models() {
  if (!library) library=Promise.all(['Soldier','Michelle'].map(name=>loader.loadAsync(ASSETS+name+'.glb')))
    .catch(error=>{library=null;throw error;});
  return library;
}

// Both assets use the Mixamo humanoid skeleton. Keep only shared bone
// rotations when transferring the walk and idle clips to Michelle.
function clipsFor(source, target, transfer) {
  const clips={};
  for(const name of ['Idle','Walk','Run']) {
    const original=source.animations.find(a=>a.name===name);
    if (!original) continue;
    const tracks=original.tracks.filter(t=>t.name.endsWith('.quaternion') && target.getObjectByName(t.name.slice(0,-11)));
    if (transfer && !tracks.length) continue;
    clips[name]=new THREE.AnimationClip(name,original.duration,transfer?tracks:original.tracks.filter(t=>!t.name.endsWith('.position')));
  }
  return clips;
}

export function createCloseup(scene,onStatus) {
  let subject=null, ticket=0, current=null;
  function clear() {
    ticket++;
    if(current) {
      current.mixer.stopAllAction(); current.mixer.uncacheRoot(current.model);
      scene.remove(current.root);
      current.materials.forEach(m=>m.dispose()); current=null;
    }
    subject=null;
  }
  async function select(id) {
    if(id===subject) return;
    clear();
    if(id===null) return;
    subject=id;
    const request=ticket, look=appearance(id);
    onStatus('Loading detailed model…');
    try {
      const assets=await models();
      if(request!==ticket) return;
      const model=clone(assets[look.body].scene), materials=[];
      model.traverse(part=>{
        if(!part.isMesh) return;
        const tint=original=>{
          const m=original.clone(); materials.push(m);
          if(m.color) m.color.multiply(new THREE.Color(dyes[look.dye]));
          return m;
        };
        part.material=Array.isArray(part.material)?part.material.map(tint):tint(part.material);
      });
      const bounds=new THREE.Box3().setFromObject(model);
      const scale=1.64*look.height/Math.max(.001,bounds.max.y-bounds.min.y);
      const root=new THREE.Group(), pivot=new THREE.Group();
      pivot.scale.set(scale*look.width,scale,scale*look.width);
      pivot.position.y=-bounds.min.y*scale; pivot.add(model); root.add(pivot);
      const mixer=new THREE.AnimationMixer(model);
      const clips=clipsFor(assets[0],model,Boolean(look.body));
      const actions=Object.fromEntries(Object.entries(clips).map(([name,clip])=>[name,mixer.clipAction(clip)]));
      scene.add(root);
      current={root,model,mixer,materials,actions,playing:null};
      onStatus(look.body?'Female avatar':'Male avatar');
    } catch {
      if(request===ticket) onStatus('Detailed model unavailable · crowd avatar active');
    }
  }
  function draw(id,x,y,z,heading,moving,fleeing,dt) {
    if(id!==subject || !current) return false;
    const {root,mixer,actions}=current;
    root.position.set(x,y,z); root.rotation.y=heading;
    const next=actions[moving?(fleeing?'Run':'Walk'):'Idle'];
    if(next && next!==current.playing) {
      current.playing?.fadeOut(.18); next.reset().fadeIn(.18).play(); current.playing=next;
    }
    mixer.update(dt);
    return true;
  }
  return {select,draw};
}

export function wardrobe(index) { return shirts[index % shirts.length]; }
