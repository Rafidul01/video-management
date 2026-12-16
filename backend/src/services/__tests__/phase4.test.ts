import assert from 'node:assert/strict';
import test from 'node:test';
import { buildDownloadFilename } from '../downloader.service.js';
import {
  computeInspectionTimestamps,
  computeKeyframeTimestamps,
} from '../frame.service.js';
import { computeNextWakeDelayMs } from '../jobRunner.service.js';
import { assertSafeFilename } from '../storage.service.js';

test('computeKeyframeTimestamps selects 3 spread timestamps for normal clips', () => {
  const ts = computeKeyframeTimestamps(20, 3);
  assert.deepEqual(ts, [3, 10, 17]);
});

test('computeKeyframeTimestamps handles sub-second and unknown durations safely', () => {
  assert.deepEqual(computeKeyframeTimestamps(0.6, 3), [0.3]);
  assert.deepEqual(computeKeyframeTimestamps(null, 3), [0.5]);
});

test('computeInspectionTimestamps captures opening frame plus spread screenshots', () => {
  const ts = computeInspectionTimestamps(60);
  assert.equal(ts.length, 6);
  assert.ok(ts[0] <= 0.5);
  assert.ok(ts[5] > 50);
});

test('assertSafeFilename accepts valid media filenames and rejects path traversal', () => {
  assert.equal(assertSafeFilename('task_123-frame-1.jpg'), 'task_123-frame-1.jpg');
  assert.throws(() => assertSafeFilename('../secret.env'));
  assert.throws(() => assertSafeFilename('videos/clip.mp4'));
  assert.throws(() => assertSafeFilename('bad file.mp4'));
});

test('buildDownloadFilename formats clean filename from pin or TikTok ID', () => {
  assert.equal(
    buildDownloadFilename({
      slotIndex: 3,
      pin: 'Bullet Train (2022)',
      postUrl: 'https://www.tiktok.com/@a/video/7700112233',
    }),
    'slot-3-bullet-train-2022.mp4',
  );
  assert.equal(
    buildDownloadFilename({
      slotIndex: 1,
      pin: null,
      postUrl: 'https://www.tiktok.com/@a/video/7700112233',
    }),
    'slot-1-7700112233.mp4',
  );
});

test('computeNextWakeDelayMs avoids timers when idle and clamps future delays', () => {
  const now = 1_700_000_000_000;
  assert.equal(computeNextWakeDelayMs(null, now), null);
  assert.equal(computeNextWakeDelayMs(new Date(now - 1000), now), 250);
  assert.equal(computeNextWakeDelayMs(new Date(now + 2000), now), 2050);
});
