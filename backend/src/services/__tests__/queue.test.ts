import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildDaySlots,
  getSlotCoordinate,
  simulateDeleteAndShift,
} from '../queue.math.js';
import { normalizeTikTokUrl, parseBulkUrls } from '../url.service.js';

test('normalizeTikTokUrl strips tracking query params and validates host', () => {
  const ok = normalizeTikTokUrl(
    'https://www.tiktok.com/@primemovies/video/7700112233?is_from_webapp=1&sender_device=pc',
  );
  assert.equal(ok.normalizedUrl, 'https://www.tiktok.com/@primemovies/video/7700112233');

  const mobile = normalizeTikTokUrl('http://m.tiktok.com/@user/video/123/');
  assert.equal(mobile.normalizedUrl, 'https://www.tiktok.com/@user/video/123');

  const invalidHost = normalizeTikTokUrl('https://youtube.com/watch?v=123');
  assert.equal(invalidHost.normalizedUrl, null);
});

test('parseBulkUrls classifies valid, invalid, and in-batch duplicates', () => {
  const parsed = parseBulkUrls(`
    https://www.tiktok.com/@a/video/1?foo=bar
    https://www.tiktok.com/@a/video/1
    https://example.com/not-tiktok
    https://vm.tiktok.com/ZM12345/
  `);

  assert.equal(parsed.length, 4);
  assert.equal(parsed[0].status, 'valid');
  assert.equal(parsed[1].status, 'duplicate_in_input');
  assert.equal(parsed[2].status, 'invalid');
  assert.equal(parsed[3].status, 'valid');
});

test('parseBulkUrls stitches query params wrapped onto the next line from Google Sheets', () => {
  const parsed = parseBulkUrls(`
    https://www.tiktok.com/@the_goodfilms/video/7716254379040410900?
    is_from_webapp=1&sender_device=pc
    https://www.tiktok.com/@filmenthusiast/video/7715817469146959126?
    is_from_webapp=1&sender_device=pc
  `);

  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].status, 'valid');
  assert.equal(
    parsed[0].normalizedUrl,
    'https://www.tiktok.com/@the_goodfilms/video/7716254379040410900',
  );
  assert.equal(parsed[1].status, 'valid');
});

test('B3 quota (10/day) splits 14 links into 10 today and 4 tomorrow', () => {
  const coords = Array.from({ length: 14 }, (_, i) => getSlotCoordinate(i, 10));
  assert.deepEqual(coords[0], { batchIndex: 0, slotIndex: 1 });
  assert.deepEqual(coords[9], { batchIndex: 0, slotIndex: 10 });
  assert.deepEqual(coords[10], { batchIndex: 1, slotIndex: 1 });
  assert.deepEqual(coords[13], { batchIndex: 1, slotIndex: 4 });
});

test('deleting faulty slot in day 0 pulls tomorrow slot 1 into today slot 10', () => {
  const links = Array.from({ length: 14 }, (_, i) => `link-${i + 1}`);
  // Delete link-3 (index 2, Today slot 3)
  const shifted = simulateDeleteAndShift(links, 2, 10);

  assert.equal(shifted.length, 13);
  // Today slot 3 becomes link-4
  assert.deepEqual(shifted[2], { item: 'link-4', batchIndex: 0, slotIndex: 3 });
  // Today slot 10 pulls link-11 (which used to be Tomorrow slot 1)
  assert.deepEqual(shifted[9], { item: 'link-11', batchIndex: 0, slotIndex: 10 });
  // Tomorrow now has links 12, 13, 14 in slots 1..3
  assert.deepEqual(shifted[10], { item: 'link-12', batchIndex: 1, slotIndex: 1 });
  assert.deepEqual(shifted[12], { item: 'link-14', batchIndex: 1, slotIndex: 3 });

  // Day 1 padded to 10 slots has 7 empty trailing boxes
  const day1Tasks = shifted
    .filter((s) => s.batchIndex === 1)
    .map((s) => ({ slotIndex: s.slotIndex, item: s.item }));
  const day1Slots = buildDaySlots(day1Tasks, 10);
  assert.equal(day1Slots.filter(Boolean).length, 3);
  assert.equal(day1Slots[3], null);
  assert.equal(day1Slots[9], null);
});
