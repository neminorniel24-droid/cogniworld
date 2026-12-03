import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';

export function addLandscape(scene, terrain, biomes, ground, sunlight) {
  const n = terrain.n;
  const sky = new Sky();
  sky.scale.setScalar(n * 5);
  const atmosphere = sky.material.uniforms;
  atmosphere.turbidity.value = 3.2;
  atmosphere.rayleigh.value = 1.15;
  atmosphere.mieCoefficient.value = 0.006;
  const direction = new THREE.Vector3(-0.8, 0.58, 0.3).normalize();
  atmosphere.sunPosition.value.copy(direction);
  scene.add(sky);
  sunlight.position.copy(direction).multiplyScalar(n);
  const wet = new Float32Array(n*n);
  biomes.forEach((row,y)=>row.forEach((b,x)=>{ wet[y*n+x] = b===1 ? 1 : 0; }));
  ground.geometry.setAttribute('river', new THREE.BufferAttribute(wet,1));
  const seconds = {value:0};
  const grain = `
    float cwHash(vec2 p){return fract(sin(dot(mod(p,289.),vec2(12.9898,78.233)))*43758.5453);}
    float cwNoise(vec2 p){
      vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f);
      return mix(mix(cwHash(i),cwHash(i+vec2(1.,0.)),f.x),
                 mix(cwHash(i+vec2(0.,1.)),cwHash(i+1.),f.x),f.y);
    }`;
  ground.material.onBeforeCompile = shader => {
    shader.uniforms.landTime=seconds;
    shader.vertexShader='attribute float river; varying float vRiver; varying vec2 vLand;\n'+shader.vertexShader;
    shader.vertexShader=shader.vertexShader.replace('#include <begin_vertex>',
      '#include <begin_vertex>\n vRiver=river; vLand=position.xz;');
    shader.fragmentShader='varying float vRiver; varying vec2 vLand; uniform float landTime;\n'+grain+'\n'+shader.fragmentShader;
    shader.fragmentShader=shader.fragmentShader.replace('#include <color_fragment>', `
      #include <color_fragment>
      float clumps=cwNoise(vLand*1.6)*.37+cwNoise(vLand*.38)*.33+cwNoise(vLand*6.5)*.19;
      diffuseColor.rgb *= .64+clumps;
      float water=smoothstep(.4,.88,vRiver);
      float wave=.5+.5*sin(vLand.y*15.+vLand.x*3.+landTime*1.5+cwNoise(vLand*1.8)*5.);
      float shimmer=pow(wave,8.)*.11;
      diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.026,.135,.138)+shimmer,water);
    `);
  };
  const habitat = new THREE.Group();
  const batches = [
    [new THREE.CylinderGeometry(.062,.10,1,7),[]],
    [new THREE.IcosahedronGeometry(1,1),[]],
    [new THREE.DodecahedronGeometry(1,0),[]],
    [new THREE.PlaneGeometry(1,1),[]],
  ];
  let seed=153627;
  function rand(){seed=(Math.imul(1664525,seed)+1013904223)>>>0;return seed/4294967296;}
  const dummy=new THREE.Object3D();
  function put(batch,x,y,z,w,h,d,color,angle=0,tilt=0){
    dummy.position.set(x,y,z); dummy.rotation.set(tilt,angle,0);
    dummy.scale.set(w,h,d); dummy.updateMatrix();
    batches[batch][1].push([dummy.matrix.clone(),new THREE.Color(color)]);
  }
  // Match the two rendered triangles in each grid square when planting details.
  function surface(x,z){
    const i=Math.floor(x), j=Math.floor(z), u=x-i, v=z-j;
    const h=(a,b)=>terrain.positions[(b*n+a)*3+1];
    if(u+v<=1)return h(i,j)*(1-u-v)+h(i+1,j)*u+h(i,j+1)*v;
    return h(i+1,j+1)*(u+v-1)+h(i+1,j)*(1-v)+h(i,j+1)*(1-u);
  }
  const leaves=[0x526c42,0x697e48,0x435c38,0x849254];
  for(let k=0;k<Math.min(1800,n*n*.12);k++){
    const x=rand()*(n-1),z=rand()*(n-1);
    const biome=biomes[Math.round(z)][Math.round(x)], y=surface(x,z);
    if(biome===0 && rand()<.38){
      const h=1.0+rand()*1.9, w=h*(.25+rand()*.12);
      put(0,x,y+h*.27,z,h*.6,h*.56,h*.6,0x705940);
      for(let l=0;l<5;l++){
        const a=l*2.4, spread=l===0?0:w*.48;
        put(1,x+Math.cos(a)*spread,y+h*(l===0?.8:.62+rand()*.13),z+Math.sin(a)*spread,w*.77,h*.27,w*.8,leaves[Math.floor(rand()*leaves.length)],a);
      }
      put(3,x,y+.026,z,w*2.3,w*1.8,1,0x302b22,0,-Math.PI/2);
    }else if(biome===2 || (biome===3 && rand()<.5)){
      const w=.17+rand()*.57;
      put(2,x,y+w*.16,z,w,w*(.45+rand()*.6),w*.74,biome===2?0x89887c:0xb49b72,rand()*6,.12);
    }
  }
  const shadeCanvas=document.createElement('canvas');shadeCanvas.width=shadeCanvas.height=32;
  const pen=shadeCanvas.getContext('2d'),gradient=pen.createRadialGradient(16,16,1,16,16,16);
  gradient.addColorStop(0,'rgba(255,255,255,.48)');gradient.addColorStop(1,'rgba(255,255,255,0)');
  pen.fillStyle=gradient;pen.fillRect(0,0,32,32);
  batches.forEach(([geometry,items],index)=>{
    if(!items.length)return;
    const material=index===3?new THREE.MeshBasicMaterial({map:new THREE.CanvasTexture(shadeCanvas),transparent:true,depthWrite:false,polygonOffset:true,polygonOffsetFactor:-1}):new THREE.MeshStandardMaterial({roughness:.92,flatShading:index===2});
    const mesh=new THREE.InstancedMesh(geometry,material,items.length);
    items.forEach(([matrix,color],i)=>{mesh.setMatrixAt(i,matrix);mesh.setColorAt(i,color);});
    habitat.add(mesh);
  });
  scene.add(habitat);
  return {setDetail(enabled){habitat.visible=enabled;},update(dt){seconds.value+=dt;}};
}
