const vec3 SUN=normalize(vec3(.62,.52,.75));
vec3 sky(vec3 d){
  float y=max(d.y,0.); vec3 c=mix(vec3(.27,.66,1.),vec3(.012,.20,.74),pow(clamp(y*1.45,0.,1.),.7)); c=mix(vec3(.70,.92,1.02),c,smoothstep(-.03,.24,y));
  float s=max(dot(d,SUN),0.); c+=vec3(1.,.96,.86)*(.20*pow(s,7.)+.5*pow(s,70.)+4.*pow(s,1500.));
  // cumulus: a slab of noise, lit from the sun's side
  if(d.y>.015){ vec2 p=vec2(atan(d.x,d.z)*2.1,d.y*4.3/(.55+d.y))+vec2(31.4,8.8); float w=fbm(p*.9+4.); float n=fbm(p*1.05+w*.75+vec2(3.7,1.3)); float cov=smoothstep(.545,.625,n+.10*(1.-smoothstep(.0,.30,d.y))-.07*smoothstep(.30,.6,d.y));
    float lit=clamp((n-fbm((p+vec2(.10,.13))*1.05+w*.75+vec2(3.7,1.3)))*4.2+.60,0.,1.); vec3 cl=mix(vec3(.60,.75,.92),vec3(1.32,1.30,1.27),lit); cl=mix(cl,vec3(1.18,1.2,1.22),smoothstep(.7,.95,n)*.5); c=mix(c,cl,cov*smoothstep(.015,.12,d.y)*.95); }
  return c; }
float path(float z){ return 1.7*sin(z*.36+.6)+.55*sin(z*.83)-.4; }
float hills(vec2 p){ float h=.9*noise(p*.16+3.)+.36*noise(p*.42+9.); h+=1.9*smoothstep(9.,24.,p.y)*noise(p*.11+vec2(5.,1.)); float k=smoothstep(.5,2.6,abs(p.x-path(p.y))); return h*k*.95+.05*noise(p*1.7)*k; }
vec3 nrm(vec2 p){ vec2 e=vec2(.03,0.); return normalize(vec3(hills(p-e.xy)-hills(p+e.xy),2.*e.x,hills(p-e.yx)-hills(p+e.yx))); }
float box(vec3 p,vec3 b,float r){ vec3 q=abs(p)-b+r; return length(max(q,0.))+min(max(q.x,max(q.y,q.z)),0.)-r; }
float towers(vec3 p){ float d=1e3; 
  d=min(d,max(length(p.xz-vec2(-6.4,21.))-1.15,p.y-7.2+.5*(p.x+6.4))); d=min(d,box(p-vec3(-4.2,2.2,22.),vec3(.95,3.1,.9),.28)); d=min(d,max(length(p.xz-vec2(-8.9,23.))-1.3,p.y-4.3)); d=min(d,box(p-vec3(-2.3,1.,24.),vec3(.8,2.1,.8),.3)); return d; }
vec4 tree(int i){ if(i==0) return vec4(3.9,0.,8.6,.95); if(i==1) return vec4(5.6,0.,10.4,1.15); if(i==2) return vec4(-4.7,0.,9.6,1.); if(i==3) return vec4(-7.3,0.,12.,1.3); if(i==4) return vec4(8.6,0.,13.,1.2); if(i==5) return vec4(-1.4,0.,15.5,.8); return vec4(4.9,0.,17.,1.); }
float trees(vec3 p){ float d=1e3; for(int i=0;i<7;i++){ vec4 t=tree(i); vec3 q=p-vec3(t.x,hills(t.xz)-.05,t.z); float b=length(q.xz)-1.35*t.w; if(b>.9||q.y>3.6*t.w){ d=min(d,max(b,q.y-3.3*t.w)+.12); continue; } float k=max(length(q.xz)-.07*t.w,abs(q.y-.45*t.w)-.6*t.w); vec3 e=(q-vec3(0.,1.62*t.w,0.))/vec3(.86,1.02,.86)/t.w; float n=noise3(q*4.2/t.w)*.30+noise3(q*10./t.w)*.15+noise3(q*24./t.w)*.06; float c=(length(e)-1.02+n)*.62*t.w; d=min(d,min(k,c)); } return d; }
vec3 shade(vec3 ro,vec3 rd,int lod){
  float t=.05,h=0.; bool hit=false; int what=0;
  for(int i=0;i<260;i++){ vec3 p=ro+rd*t; float a=(p.y-hills(p.xz))*.55,b=towers(p)*.9,q=trees(p); h=min(min(a,b),q); if(h<.0012*t){ hit=true; what=h==a?0:h==b?1:2; break; } t+=max(h,.004); if(t>70.) break; }
  if(!hit) return sky(rd);
  vec3 p=ro+rd*t,c; float fog=1.-exp(-t*t*.00030);
  if(what==1){ vec2 e=vec2(.01,0.); vec3 n=normalize(vec3(towers(p+e.xyy)-towers(p-e.xyy),towers(p+e.yxy)-towers(p-e.yxy),towers(p+e.yyx)-towers(p-e.yyx))); float f=.22+.78*pow(1.-max(dot(n,-rd),0.),3.); c=mix(vec3(.0,.22,.80),sky(reflect(rd,n)),f*.7); float line=smoothstep(.42,.5,abs(fract(p.y*3.2)-.5)); c+=vec3(.35,.7,1.)*line*.34; c+=vec3(1.)*pow(max(dot(reflect(rd,n),SUN),0.),60.)*1.2; c=mix(c,vec3(.72,.90,1.02),clamp(fog*.9,0.,.5)); return c; }
  if(what==2){ vec2 e=vec2(.02,0.); vec3 n=normalize(vec3(trees(p+e.xyy)-trees(p-e.xyy),trees(p+e.yxy)-trees(p-e.yxy),trees(p+e.yyx)-trees(p-e.yyx))); float sh=1.,ts=.08; for(int i=0;i<16;i++){ float k=trees(p+SUN*ts); sh=min(sh,5.*k/ts); ts+=clamp(k,.05,.3); if(sh<.02) break; } sh=clamp(sh,0.,1.); float g=noise3(p*22.); c=mix(vec3(.03,.26,.02),vec3(.32,.78,.04),.25+.55*g); c*=vec3(1.6,1.45,1.)*max(dot(n,SUN),0.)*(.25+.75*sh)+vec3(.26,.44,.52)*(.55+.45*n.y); c+=vec3(.55,.85,.08)*pow(max(dot(rd,SUN),0.),3.)*.38*g; return mix(c,vec3(.62,.88,1.02),clamp(fog,0.,.6)); }
  vec3 n=nrm(p.xz); float dx=p.x-path(p.z),w=.62;
  // grass: short blades far away are only a shimmer
  float g=noise(p.xz*vec2(38.,16.))*.5+noise(p.xz*vec2(90.,40.))*.5, patches=fbm(p.xz*.55);
  vec3 ga=mix(vec3(.07,.40,.02),vec3(.36,.82,.03),smoothstep(.3,.72,patches)); ga*=.72+.5*g*exp(-t*.08); n=normalize(n+vec3(g-.5,0.,noise(p.zx*31.)-.5)*.22*exp(-t*.14));
  float dif=max(dot(n,SUN),0.),sh=1.; float ts=.1; for(int i=0;i<28;i++){ vec3 q=p+SUN*ts; float k=min(min(q.y-hills(q.xz),towers(q)),trees(q)); sh=min(sh,7.*k/ts); ts+=clamp(k,.05,.6); if(sh<.02||ts>14.) break; } sh=clamp(sh,0.,1.);
  c=ga*(vec3(1.55,1.42,1.05)*dif*(.22+.78*sh)+vec3(.30,.50,.62)*(.5+.5*n.y)); c+=vec3(.55,.75,.05)*pow(max(dot(rd,SUN),0.),4.)*.34*g; c+=vec3(.7,1.,.4)*pow(clamp(1.+dot(n,rd),0.,1.),4.)*.22;
  // the white path with glass at both sides
  float edge=smoothstep(w+.02,w,abs(dx))*smoothstep(12.5,10.,p.z); vec3 r=reflect(rd,normalize(vec3(.012*(noise(p.xz*5.)-.5),1.,.0))); vec3 pc=mix(vec3(.93,.98,1.02)*(.72+.38*sh),sky(r),.18+.6*pow(1.-abs(rd.y),4.)); c=mix(c,pc,edge); float rim=smoothstep(.07,.0,abs(abs(dx)-w-.05)); rim*=smoothstep(12.5,10.,p.z); c=mix(c,vec3(.30,.95,.72),rim*.75); c+=vec3(.7,1.,.95)*smoothstep(.018,.0,abs(abs(dx)-w-.085))*.9*smoothstep(12.,9.,p.z);
  return mix(c,vec3(.62,.88,1.02),clamp(fog,0.,.62)); }
struct B{ vec3 c; float r; }; 
const int N=9; 
B bub(int i){ if(i==0) return B(vec3(2.75,1.75,3.6),.72); if(i==1) return B(vec3(-2.75,1.18,3.9),.42); if(i==2) return B(vec3(3.45,.62,4.4),.30); if(i==3) return B(vec3(-1.9,2.55,5.4),.34); if(i==4) return B(vec3(1.35,2.72,5.2),.2); if(i==5) return B(vec3(-3.7,2.45,5.6),.5); if(i==6) return B(vec3(.55,.62,3.),.12); if(i==7) return B(vec3(4.6,2.75,6.2),.4); return B(vec3(-.7,1.75,4.6),.11); }
vec3 scene(vec2 uv){ vec3 ro=vec3(0.,1.28,-1.6),rd=normalize(vec3(uv.x,uv.y+.13,1.45)); 
  vec3 c=shade(ro,rd,0); 
  for(int k=N-1;k>=0;k--){ B b=bub(k); vec3 o=ro-b.c; float q=dot(o,rd),d=q*q-dot(o,o)+b.r*b.r; if(d<0.) continue; float t=-q-sqrt(d); vec3 n=normalize(o+rd*t); float f=pow(1.-max(dot(n,-rd),0.),2.6); vec3 r1=reflect(rd,n),n2=-normalize(o+rd*(-q+sqrt(d))),r2=reflect(rd,n2);
    vec3 ref=sky(vec3(r1.x,abs(r1.y)*.9+.02,r1.z)); if(r1.y<-.02) ref=mix(vec3(.18,.62,.10),ref,.35); vec3 back=sky(vec3(r2.x,abs(r2.y),r2.z)); float th=.65+.5*n.y+.35*noise(n.xy*3.+float(k)*7.)+f*.8; vec3 ir=film(th*1.35);
    c=c*(1.-.42*f)*vec3(.97,1.,1.02); c+=ref*(.05+.75*f)*mix(vec3(1.),ir,.55)*.85; c+=back*.075*ir; c+=(ir-.25)*f*.62; c+=(ir-.5)*.10*smoothstep(.2,.9,length(n.xy)); float s=pow(max(dot(r1,SUN),0.),420.)*5.+pow(max(dot(r2,SUN),0.),260.)*1.6; c+=vec3(1.)*s; 
    float win=smoothstep(.10,.05,length((n.xy-vec2(-.46,.55))*mat2(.8,.6,-.6,.8)*vec2(1.,2.4))); c+=vec3(1.)*win*.9; c+=vec3(.8,1.,1.)*smoothstep(.16,.02,abs(length(n.xy+vec2(-.08,.06))-.80))*smoothstep(.1,.8,dot(normalize(n.xy),normalize(vec2(.6,-.8))))*.28; }
  return c; }
void main(){ vec3 s=vec3(0.); for(int y=0;y<AA;y++) for(int x=0;x<AA;x++){ vec2 f=gl_FragCoord.xy+O+(vec2(x,y)+.5)/float(AA)-.5; s+=min(scene((2.*f-R)/R.y),vec3(6.)); } vec3 c=s/float(AA*AA); vec2 u=(gl_FragCoord.xy+O)/R; c*=1.02; c=tone(c*.80); c=mix(vec3(dot(c,vec3(.3,.59,.11))),c,1.13); col=vec4(c+(hash(gl_FragCoord.xy+O)-.5)/255.,1.); }
