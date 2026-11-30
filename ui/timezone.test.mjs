import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {boundary,resolveWallTime} from './timezone.mjs';

test('aware PostgreSQL and MySQL timestamps resolve the selected zone',()=>{
 assert.equal(boundary('2026-01-01T09:00','timestamp with time zone','postgres','Asia/Tokyo'),'2026-01-01T00:00:00.000Z');
 assert.equal(boundary('2026-01-01T09:00','timestamp','mysql','Asia/Tokyo'),'2026-01-01 00:00:00');
});
test('naive values stay literal unless their stored zone is supplied',()=>{
 assert.equal(boundary('2026-01-01T09:00','timestamp without time zone','postgres','Asia/Tokyo'),'2026-01-01T09:00');
 assert.equal(boundary('2026-01-01T09:00','datetime','mysql','Asia/Tokyo','UTC'),'2026-01-01T00:00');
});
test('DST gaps and folds are rejected instead of guessing',()=>{
 assert.throws(()=>resolveWallTime('2026-03-08T02:30','America/New_York'),/Nonexistent/);
 assert.throws(()=>resolveWallTime('2026-11-01T01:30','America/New_York'),/Ambiguous/);
 assert.equal(resolveWallTime('2026-03-08T03:30','America/New_York').toISOString(),'2026-03-08T07:30:00.000Z');
});
