// Review the date-only output before committing. The application never fetches this API.
import { writeFile } from 'node:fs/promises';

const spans=[[2020,2029],[2030,2035]];
const dates=new Set(), sources=[];
for(const [first,last] of spans){
  const url=new URL('https://www.hebcal.com/hebcal');
  url.search=new URLSearchParams({v:'1',cfg:'json',maj:'on',i:'on',start:`${first}-01-01`,end:`${last}-12-31`});
  const response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(30_000)});
  if(!response.ok)throw Error(`Hebcal request failed: ${response.status}`);
  const {items}=await response.json();
  if(!Array.isArray(items))throw Error('Unexpected Hebcal response');
  const byYear=new Map();
  for(const item of items.filter(i=>i.category==='holiday'&&i.yomtov===true)){
    const date=item.date, year=typeof date==='string'?Number(date.slice(0,4)):NaN;
    if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||year<first||year>last||
      !Number.isFinite(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date||dates.has(date)){
      throw Error('Unexpected or duplicate holiday date');
    }
    dates.add(date);
    byYear.set(year,(byYear.get(year)??0)+1);
  }
  for(let year=first;year<=last;year++){
    // The Israel schedule has eight Yom Tov dates per civil year in this range.
    if(byYear.get(year)!==8)throw Error(`Incomplete or changed schedule for ${year}`);
  }
  sources.push(url.href);
}
const data={
  source:'Hebcal.com Jewish Calendar REST API',
  license:'CC BY 4.0',
  licenseUrl:'https://creativecommons.org/licenses/by/4.0/',
  region:'Israel',
  coverageStart:'2020-01-01',
  coverageEnd:'2035-12-31',
  sources,
  dates:[...dates].sort()
};
await writeFile(new URL('../src/data/israel-yomtov.json',import.meta.url),JSON.stringify(data,null,2)+'\n');
