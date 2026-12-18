import * as T from 'three'
import {OrbitControls} from 'three/examples/jsm/controls/OrbitControls.js'

export const colors=['#35e1b5','#ffad52','#58bcff']
export function tankScene(canvas:HTMLCanvasElement){
  const renderer=new T.WebGLRenderer({canvas,alpha:true,antialias:true})
  renderer.setPixelRatio(Math.min(2,devicePixelRatio))
  const scene=new T.Scene(),camera=new T.OrthographicCamera(-7,7,4,-4,.1,100)
  camera.position.set(3,6,19)
  const orbit=new OrbitControls(camera,canvas)
  orbit.target.set(0,2,0);orbit.minZoom=.65;orbit.maxZoom=3
  orbit.maxPolarAngle=Math.PI*.49;orbit.enablePan=false;orbit.update()
  const key=new T.DirectionalLight(0xfffaff,2.4)
  key.position.set(4,9,6)
  scene.add(key,new T.HemisphereLight(0xf3faff,0x8393ca,1.8))
  function mesh(g:T.BufferGeometry,color:string,x:number,y:number,z:number,opacity=1){
    const material=new T.MeshStandardMaterial({color,roughness:.36,metalness:.18,
      transparent:opacity<1,opacity,depthWrite:opacity===1})
    const part=new T.Mesh(g,material)
    part.position.set(x,y,z);scene.add(part);return part
  }
  const metal='#98a9c5',dark='#344460'
  mesh(new T.BoxGeometry(13,.25,5.6),dark,0,-.15,0)
  const tanks=colors.map((color,i)=>{
    const x=(i-1)*4.15
    const cylinder=(r:number,h:number)=>new T.CylinderGeometry(r,r,h,64)
    mesh(cylinder(1.59,.32),dark,x,.16,0)
    mesh(cylinder(1.46,3.8),'#c5e0ff',x,2.24,0,.14)
    for(const y of [.36,4.12])mesh(cylinder(1.5,.14),metal,x,y,0)
    for(const y of [1.32,2.24,3.16])
      mesh(new T.TorusGeometry(1.465,.028,8,64),metal,x,y,0).rotation.x=Math.PI/2
    mesh(cylinder(1.53,.1),color,x,.45,0)
    mesh(new T.CylinderGeometry(.6,1.5,.36,48),metal,x,4.36,0)
    mesh(cylinder(.58,.16),dark,x,4.59,0)
    mesh(cylinder(.4,.1),color,x,4.71,0)
    for(let n=0;n<11;n++)
      mesh(new T.BoxGeometry(n%5===0?.34:.17,.032,.04),'#ffffff',x+.37,.51+.345*n,1.46)
    const fluid=mesh(cylinder(1.425,1),color,x,.5,0)
    const pipe=new T.CatmullRomCurve3([new T.Vector3(x,.66,1.4),new T.Vector3(x,.66,2),
      new T.Vector3(x+.3,.66,2.34),new T.Vector3(x+1.67,.66,2.34)])
    mesh(new T.TubeGeometry(pipe,32,.125,12,false),metal,0,0,0)
    const pulse=mesh(new T.SphereGeometry(.19),color,0,0,0)
    pulse.visible=false
    return {fluid,pulse,pipe}
  })
  function draw(){renderer.render(scene,camera)}
  function resize(){
    const w=canvas.clientWidth,h=canvas.clientHeight
    if(!w||!h)return
    const size=Math.max(3.75,7.3*h/w)
    camera.left=-size*w/h;camera.right=-camera.left;camera.top=size;camera.bottom=-size
    camera.updateProjectionMatrix();renderer.setSize(w,h,false);draw()
  }
  const observer=new ResizeObserver(resize);observer.observe(canvas)
  orbit.addEventListener('change',draw);resize()
  let frame=0,levels=[0,0,0]
  return {
    update(next:number[],duration:number){
      cancelAnimationFrame(frame)
      const initial=[...levels],start=performance.now()
      function tick(){
        const t=duration?Math.min(1,(performance.now()-start)/duration):1
        tanks.forEach(({fluid,pipe,pulse},i)=>{
          const diff=next[i]-initial[i]
          levels[i]=initial[i]+diff*t
          fluid.visible=levels[i]>0
          fluid.scale.y=Math.max(.001,levels[i]*3.56)
          fluid.position.y=.49+fluid.scale.y/2
          pulse.visible=diff!==0&&t<1
          pipe.getPointAt(diff>0?1-(t*3%1):t*3%1,pulse.position)
        })
        draw()
        if(t<1)frame=requestAnimationFrame(tick)
      }
      tick()
    },
    dispose(){
      cancelAnimationFrame(frame);observer.disconnect();orbit.dispose()
      scene.traverse(m=>{if(m instanceof T.Mesh){m.geometry.dispose();m.material.dispose()}})
      renderer.dispose()
    }
  }
}
