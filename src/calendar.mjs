import { HDate, HebrewCalendar, flags } from '@hebcal/core';
export function isWorkday(date){
  const [y,m,d]=date.split('-').map(Number);
  // HDate expects a Gregorian date in the caller's local timezone.
  const g=new Date(y,m-1,d,12);
  if([5,6].includes(g.getDay()))return false;
  return !HebrewCalendar.getHolidaysOnDate(new HDate(g),true)?.some(e=>(e.getFlags()&flags.CHAG)!==0);
}
