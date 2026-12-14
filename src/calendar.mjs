import israel from './data/israel-yomtov.json' with { type: 'json' };

const holidays = new Set(israel.dates);
export function isWorkday(date){
  // The caller provides an Israel-local date, not a timestamp. UTC is used
  // here only to calculate the civil weekday without host timezone or DST.
  if(typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date)||
     date<israel.coverageStart||date>israel.coverageEnd) return false;
  const day=new Date(date+'T12:00:00Z');
  if(!Number.isFinite(+day)||day.toISOString().slice(0,10)!==date)return false;
  return ![5,6].includes(day.getUTCDay())&&!holidays.has(date);
}
