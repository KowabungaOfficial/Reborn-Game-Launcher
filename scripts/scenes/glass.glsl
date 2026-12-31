// Sheets of glass that flow into each other, lit from above.
float fold(float x,float i){ return .34*sin(x*(.62+.13*i)+i*1.9)+.17*sin(x*(1.27-.07*i)+i*3.1)+.05*sin(x*2.9+i*5.3); }
vec3 scene(vec2 uv){ float a=.42; uv=mat2(cos(a),-sin(a),sin(a),cos(a))*uv*1.02;
#ifdef DARK
  vec3 c=mix(vec3(.004,.012,.035),vec3(.012,.05,.13),smoothstep(-1.4,1.4,uv.y));
#else
  vec3 c=mix(vec3(.62,.80,.98),vec3(.90,.96,1.02),smoothstep(-1.4,1.4,uv.y));
#endif
  for(int k=0;k<9;k++){ float i=float(k),y=1.30-i*.34+fold(uv.x+.12*i,i); float d=y-uv.y, w=.62+.16*sin(i*2.3+uv.x*.8); if(d<-.34) continue; float t=clamp(d/w,0.,1.);
    float sl=(fold(uv.x+.02+.12*i,i)-fold(uv.x-.02+.12*i,i))/.04, light=.5+.5*sin(sl*1.7+i*.9+.6); vec3 hue=.5+.5*cos(6.2831*(vec3(.02,.30,.52)+.055*i+.05*sl+.04*uv.x));
#ifdef DARK
    vec3 body=mix(vec3(.01,.10,.42),vec3(.02,.42,.78),light); body=mix(body,vec3(.20,.10,.62),.40*(.5+.5*sin(i*1.7+uv.x*.9))); body=mix(body,vec3(.0,.55,.62),.32*(.5+.5*sin(i*2.9-uv.x*.7)));
    vec3 s=body*(.10+1.15*pow(1.-t,2.6))*(.30+.95*light); s+=vec3(.55,.86,1.)*exp(-d*46.)*(.18+.95*pow(light,2.))*.85; s+=vec3(.35,.75,1.)*exp(-d*9.)*.16*light; float al=smoothstep(-.0035,.0035,d)*(.90*pow(1.-t,1.15)+.06);
    c=mix(c*(1.-.42*exp(-abs(d)*15.)*step(d,.0036)),s+c*.18,al);
#else
    vec3 body=mix(vec3(.16,.54,1.),vec3(.70,.92,1.03),light); body=mix(body,vec3(.72,.70,1.04),.42*(.5+.5*sin(i*1.7+uv.x*.9))); body=mix(body,vec3(.55,.98,.98),.34*(.5+.5*sin(i*2.9-uv.x*.7)));
    vec3 s=mix(body,vec3(.97,1.01,1.05),.12+.62*t); s+=vec3(1.)*exp(-d*50.)*.55*(.3+light); s*=1.-.10*exp(-d*7.)*(1.-light); float al=smoothstep(-.0035,.0035,d)*(.86*pow(1.-t,1.1)+.05); c=mix(c*(1.-vec3(.20,.13,.07)*exp(-abs(d)*13.)*step(d,.0036)),s,al);
#endif
  } return c; }
void main(){ vec3 s=vec3(0.); for(int y=0;y<AA;y++) for(int x=0;x<AA;x++){ vec2 f=gl_FragCoord.xy+O+(vec2(x,y)+.5)/float(AA)-.5; s+=scene((2.*f-R)/R.y); } vec3 c=s/float(AA*AA);
#ifdef DARK
  c=tone(c*.82);
#else
  c=pow(clamp(c,0.,1.),vec3(1./1.35));
#endif
  col=vec4(c+(hash(gl_FragCoord.xy+O)-.5)/170.,1.); }
