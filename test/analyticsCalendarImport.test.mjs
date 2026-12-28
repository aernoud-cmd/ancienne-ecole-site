import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseCalendarNights} from '../netlify/functions/_lib/airbnbSync.mjs';
test('Calendar dependency preserves all-day blocks and skips cancelled stays',()=>{
 const event=(id,status)=>['BEGIN:VEVENT','UID:'+id,'DTSTART;VALUE=DATE:20270327','DTEND;VALUE=DATE:20270330','STATUS:'+status,'END:VEVENT'];
 const feed=(...events)=>['BEGIN:VCALENDAR','VERSION:2.0',...events.flat(),'END:VCALENDAR',''].join('\r\n');
 assert.deepEqual(parseCalendarNights(feed(event('a','CONFIRMED'),event('b','CANCELLED'))),{nights:['2027-03-27','2027-03-28','2027-03-29'],eventCount:1});
 assert.deepEqual(parseCalendarNights(feed(event('a','CANCELLED'))),{nights:[],eventCount:0});
 assert.throws(()=>parseCalendarNights('invalid'));
});
