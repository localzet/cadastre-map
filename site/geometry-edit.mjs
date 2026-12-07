// Manual draft polygons are separate from source and match evidence.
function cross(a,b,c){return (b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0])}
const on=(a,b,p)=>Math.abs(cross(a,b,p))<1e-14&&p[0]>=Math.min(a[0],b[0])-1e-12&&p[0]<=Math.max(a[0],b[0])+1e-12&&p[1]>=Math.min(a[1],b[1])-1e-12&&p[1]<=Math.max(a[1],b[1])+1e-12;
function intersects(a,b,c,d){const x=cross(a,b,c),y=cross(a,b,d),z=cross(c,d,a),w=cross(c,d,b);return (x*y<0&&z*w<0)||on(a,b,c)||on(a,b,d)||on(c,d,a)||on(c,d,b)}
export function validateDraft(g){
 if(g?.type!=='Polygon'||!Array.isArray(g.coordinates)||g.coordinates.length!==1)throw Error('Редактор поддерживает простой полигон без отверстий.');
 const ring=g.coordinates[0];
 if(!Array.isArray(ring)||ring.length<4||ring.length>501)throw Error('Нужно от 3 до 500 вершин.');
 for(const p of ring)if(!Array.isArray(p)||p.length!==2||!p.every(Number.isFinite)||p[0]<38||p[0]>44.4||p[1]<45.9||p[1]>50.4)throw Error('Координаты вне демо-области.');
 const eq=(a,b)=>a[0]===b[0]&&a[1]===b[1];
 if(!eq(ring[0],ring.at(-1)))throw Error('Полигон не замкнут.');
 const n=ring.length-1,pts=ring.slice(0,-1);
 if(new Set(pts.map(p=>p.join(','))).size!==n)throw Error('Повторяющиеся вершины.');
 const [x,y]=ring[0];let area=0;
 for(let i=0;i<n;i++){const a=ring[i],b=ring[i+1];area+=(a[0]-x)*(b[1]-y)-(b[0]-x)*(a[1]-y);
  if(Math.abs(a[0]-x)>.02||Math.abs(a[1]-y)>.02)throw Error('Слишком большой контур здания.');
  for(let j=i+2;j<n;j++){if(i===0&&j===n-1)continue;if(intersects(a,b,ring[j],ring[j+1]))throw Error('Самопересечение контура.')}
 }
 if(Math.abs(area)<1e-12)throw Error('Нулевая или слишком малая площадь.');
 return {type:'Polygon',coordinates:[ring.map(p=>[...p])]};
}
