import * as T from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'

export const colors={ok:'#35dfb0',low:'#ffb839',expiry:'#ff5469',hold:'#559aff',empty:'#8492ad'}
export type Slot={id:number,rack:string,shelf:string,bin:string,state:keyof typeof colors}

function groups(rows:Slot[],key:'rack'|'shelf'){
  const map=new Map<string,Slot[]>()
  for(const item of rows){
    if(!map.has(item[key]))map.set(item[key],[])
    map.get(item[key])!.push(item)
  }
  return [...map.entries()].sort(([a],[b])=>a.localeCompare(b,'ru',{numeric:true}))
}

export function warehouseScene(canvas:HTMLCanvasElement,rows:Slot[],pick:(id:number)=>void){
  const renderer=new T.WebGLRenderer({canvas,antialias:true,alpha:true})
  renderer.setPixelRatio(Math.min(window.devicePixelRatio,2))
  const scene=new T.Scene(),camera=new T.OrthographicCamera(-1,1,1,-1,.01,10000)
  const controls=new OrbitControls(camera,canvas)
  controls.maxPolarAngle=Math.PI*.49
  controls.minZoom=.4
  controls.maxZoom=100
  controls.zoomToCursor=true
  scene.add(new T.HemisphereLight(0xe4eeff,0xa5adcc,1.9))
  const light=new T.DirectionalLight(0xfff4dd,2.1)
  light.position.set(6,12,8)
  scene.add(light)
  const cube=new T.BoxGeometry()
  const lit=new T.MeshStandardMaterial({roughness:.72})
  const flat=new T.MeshBasicMaterial()
  const parts:{matrix:T.Matrix4,color:string,id?:number}[]=[]
  const positions=new Map<number,T.Vector3>()
  const labels:T.Sprite[]=[]
  function box(x:number,y:number,z:number,w:number,h:number,d:number,color:string,id?:number){
    parts.push({matrix:new T.Matrix4().makeScale(w,h,d).setPosition(x,y,z),color,id})
  }
  const racks=groups(rows,'rack').map(([name,items])=>({name,levels:groups(items,'shelf')}))
  const columns=Math.ceil(Math.sqrt(racks.length/2))
  const width=Math.max(1,...racks.flatMap(r=>r.levels.map(([,bins])=>bins.length)))*2
  const height=Math.max(...racks.map(r=>r.levels.length))*1.6
  const W=columns*(width+2)+2,D=Math.ceil(racks.length/columns)*5+1
  box(0,-.17,0,W,.32,D,'#374560')
  for(let i=1;i<W;i++)box(i-W/2,0,0,.012,.01,D,'#50617b')
  for(let i=1;i<D;i++)box(0,0,i-D/2,W,.01,.012,'#50617b')
  for(const sign of [-1,1]){
    box(sign*(W/2-.4),0,0,.05,.024,D-.75,'#ddae53')
    box(0,0,sign*(D/2-.4),W-.75,.024,.05,'#ddae53')
  }
  racks.forEach(({name,levels},i)=>{
    const x=(i%columns-(columns-1)/2)*(width+2),z=Math.floor(i/columns)*5-D/2+2.6
    const n=Math.max(...levels.map(([,bins])=>bins.length)),h=levels.length*1.6
    box(x,.02,z,n*2+.45,.025,1.95,'#202a40')
    for(let k=0;k<n*2;k++)box(x-n+k+.5,.015,z+1.24,.62,.03,.065,'#f3bf5e')
    for(let k=0;k<=n;k++)for(const side of [-.76,.76]){
      box(x-n+k*2,h/2,z+side,.105,h+.26,.105,'#748ca5')
      box(x-n+k*2,.15,z+side,.2,.3,.2,'#ffb648')
    }
    for(let k=0;k<=levels.length;k++){
      const y=.18+k*1.6
      box(x,y,z,n*2,.12,1.48,'#556682')
      for(const side of [-.76,.76])box(x,y,z+side,n*2,.12,.08,'#f78739')
    }
    levels.forEach(([,bins],level)=>{
      bins.sort((a,b)=>a.bin.localeCompare(b.bin,'ru',{numeric:true})).forEach((slot,j)=>{
        const cx=x-n+1+j*2,y=.25+level*1.6,id=slot.id
        positions.set(id,new T.Vector3(cx,y+.73,z))
        box(cx,y+.02,z,1.81,.045,1.39,'#2a354e',id)
        for(const sign of [-1,1])box(cx,y-.065,z+sign*.815,1.58,.105,.04,colors[slot.state],id)
        if(slot.state==='empty')return
        const count=id%3===0?2:1
        for(let l=0;l<count;l++){
          const bx=cx+(l-(count-1)/2)*.85,bw=count===1?1.57:.77,bh=.85+((id+l)%4)*.115
          box(bx,y+.05+bh/2,z,bw,bh,1.22,id%2?'#c79359':'#dda965',id)
          box(bx,y+.06+bh/2,z,.17,bh+.01,1.235,'#f6d29a',id)
          for(const sign of [-1,1]){
            box(bx-bw*.23,y+.32,z+sign*.621,bw*.36,.24,.014,'#fffbef',id)
            box(bx-bw*.23,y+.31,z+sign*.631,bw*.26,.045,.01,'#314055',id)
            box(bx+bw*.29,y+bh-.14,z+sign*.63,.165,.165,.018,colors[slot.state],id)
          }
        }
      })
    })
    const sheet=document.createElement('canvas')
    sheet.width=320;sheet.height=80
    const ctx=sheet.getContext('2d')!
    ctx.fillStyle='#192136';ctx.fillRect(0,0,320,80)
    ctx.fillStyle='#e3e5ff';ctx.font='bold 52px Segoe UI';ctx.textAlign='center'
    ctx.fillText(name||'Без стеллажа',160,56,300)
    const map=new T.CanvasTexture(sheet)
    map.colorSpace=T.SRGBColorSpace;map.minFilter=T.LinearFilter
    const sprite=new T.Sprite(new T.SpriteMaterial({map}))
    sprite.position.set(x,h+.95,z);sprite.scale.set(2.85,.72,1)
    labels.push(sprite);scene.add(sprite)
  })
  const mesh=new T.InstancedMesh(cube,lit,parts.length)
  parts.forEach(({matrix,color},i)=>{mesh.setMatrixAt(i,matrix);mesh.setColorAt(i,new T.Color(color))})
  scene.add(mesh)
  const targets=new T.InstancedMesh(cube,flat,rows.length)
  rows.forEach(({id},i)=>targets.setMatrixAt(i,new T.Matrix4().makeScale(1.9,1.45,1.48).setPosition(positions.get(id)!)))
  const outline=new T.LineSegments(new T.EdgesGeometry(cube),new T.LineBasicMaterial({color:0xc2fffb,depthTest:false}))
  outline.scale.set(1.94,1.48,1.55);outline.renderOrder=10;outline.visible=false
  scene.add(outline)
  const center=new T.Vector3(0,height*.44,0)
  const span=Math.hypot(W,D,height)
  function draw(){renderer.render(scene,camera)}
  function reset(){
    controls.target.copy(center)
    camera.position.copy(center).add(new T.Vector3(.58,.65,1).multiplyScalar(span))
    camera.zoom=1;camera.updateProjectionMatrix();controls.update();draw()
  }
  function resize(){
    const w=canvas.clientWidth,h=canvas.clientHeight
    if(!w||!h)return
    renderer.setSize(w,h,false)
    const size=Math.max((W*.87+D*.51)*h/w,height+W*.28+D*.49+1)*.56
    camera.left=-size*w/h;camera.right=-camera.left;camera.top=size;camera.bottom=-size
    camera.updateProjectionMatrix();draw()
  }
  const observer=new ResizeObserver(resize)
  observer.observe(canvas)
  controls.addEventListener('change',draw)
  reset();resize()
  const ray=new T.Raycaster()
  let start=[0,0]
  function down(e:PointerEvent){start=[e.clientX,e.clientY]}
  function up(e:PointerEvent){
    if(Math.hypot(e.clientX-start[0],e.clientY-start[1])>5||e.button!==0)return
    const rect=canvas.getBoundingClientRect()
    ray.setFromCamera(new T.Vector2((e.clientX-rect.left)/rect.width*2-1,1-(e.clientY-rect.top)/rect.height*2),camera)
    const hit=ray.intersectObject(targets)[0]
    if(hit?.instanceId!=null)pick(rows[hit.instanceId].id)
  }
  canvas.addEventListener('pointerdown',down)
  canvas.addEventListener('pointerup',up)
  let disposed=false
  function animate(from:number,to:number,ms:number){
    const a=positions.get(from),b=positions.get(to)
    if(!a&&!b||matchMedia('(prefers-reduced-motion: reduce)').matches)return
    const color=a&&b?0xb59aff:a?0xff9358:0x43f6c3
    const material=new T.MeshBasicMaterial({color,depthTest:false,transparent:true})
    const cargo=new T.Mesh(cube,material)
    cargo.renderOrder=13
    const start=a||new T.Vector3(-W*.42,.5,D*.41)
    const end=b||new T.Vector3(W*.42,.5,D*.41)
    const mid=start.clone().lerp(end,.5)
    mid.y=Math.max(start.y,end.y)+1.2
    mid.z+=1
    const path=new T.CatmullRomCurve3([start,mid,end])
    const trail=new T.Line(new T.BufferGeometry().setFromPoints(path.getPoints(48)),
      new T.LineDashedMaterial({color,dashSize:.14,gapSize:.09,transparent:true,opacity:.85,depthTest:false}))
    trail.computeLineDistances();trail.renderOrder=12
    scene.add(cargo,trail)
    const began=performance.now()
    let frame=0
    function tick(){
      const t=Math.min(1,(performance.now()-began)/ms)
      path.getPointAt(t*t*(3-2*t),cargo.position)
      cargo.scale.setScalar(.35+.35*Math.sin(Math.PI*t))
      cargo.rotation.y=t*Math.PI
      draw()
      if(t<1)frame=requestAnimationFrame(tick)
    }
    tick()
    return ()=>{
      cancelAnimationFrame(frame);scene.remove(cargo,trail)
      trail.geometry.dispose();trail.material.dispose();material.dispose()
      if(!disposed)draw()
    }
  }
  return {reset,animate,
    select(id:number,focus=false){
      const pos=positions.get(id)
      outline.visible=!!pos
      if(pos){
        outline.position.copy(pos)
        if(focus){
          controls.target.copy(pos)
          camera.position.copy(pos).add(new T.Vector3(.34,.24,2.6))
          camera.zoom=Math.max(.5,camera.top/Math.max(1.65,2.25*canvas.clientHeight/canvas.clientWidth))
          camera.updateProjectionMatrix();controls.update()
        }
      }
      draw()
    },
    zoom(factor:number){
      camera.zoom=T.MathUtils.clamp(camera.zoom*factor,controls.minZoom,controls.maxZoom)
      camera.updateProjectionMatrix();draw()
    },
    dispose(){
      disposed=true
      observer.disconnect();controls.dispose()
      canvas.removeEventListener('pointerdown',down);canvas.removeEventListener('pointerup',up)
      labels.forEach(l=>{l.material.map?.dispose();l.material.dispose()})
      outline.geometry.dispose();outline.material.dispose()
      mesh.dispose();targets.dispose();cube.dispose();lit.dispose();flat.dispose();renderer.dispose()
    }}
}
