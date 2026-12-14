import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cleanPinLabel,
  resolveCaptionsAndTagline,
  sanitizeSocialText,
} from '../ai.service.js';

test('sanitizeSocialText expands contractions and strips punctuation', () => {
  assert.equal(
    sanitizeSocialText("He's not wrong, don't you think?!"),
    'He is not wrong do not you think',
  );
  assert.equal(
    sanitizeSocialText("It's crazy—can't believe they're doing this!"),
    'It is crazy cannot believe they are doing this',
  );
});

test('sanitizeSocialText preserves at most 2 short lines when allowNewline is true', () => {
  assert.equal(
    sanitizeSocialText("Line one, right?\nHe's waiting - always!", true),
    'Line one right\nHe is waiting always',
  );
  assert.equal(
    sanitizeSocialText("Short\nhook,\nhere!", false),
    'Short hook here',
  );
});

test('sanitizeSocialText enforces leading capital and pronoun I while keeping proper nouns', () => {
  assert.equal(
    sanitizeSocialText('jason waits at Crystal Lake while i watch'),
    'Jason waits at Crystal Lake while I watch',
  );
  assert.equal(
    sanitizeSocialText('she waited at the door\nfor FBI backup', true),
    'She waited at the door\nfor FBI backup',
  );
});

test('resolveCaptionsAndTagline selects tagline from generated captions', () => {
  const result = resolveCaptionsAndTagline([
    { text: "He's too calm right now!", approach: 'Fan reaction', isBest: true, isTagline: false },
    {
      text: 'Joker warns the room while everyone freezes in fear',
      approach: 'Scene description',
      isBest: false,
      isTagline: true,
    },
    { text: 'Every word feels unpredictable', approach: 'Performance', isBest: false, isTagline: false },
  ]);

  assert.equal(result.bestCaption, 'He is too calm right now');
  assert.equal(result.tagline, 'Joker warns the room while everyone freezes in fear');
  assert.equal(result.captions.filter((c) => c.isBest).length, 1);
  assert.equal(result.captions.filter((c) => c.isTagline).length, 1);
});

test('resolveCaptionsAndTagline falls back to a distinct caption when isTagline is omitted', () => {
  const result = resolveCaptionsAndTagline([
    { text: 'Best overall reaction', isBest: true },
    { text: 'Scene focused backup option', isBest: false },
  ]);

  assert.equal(result.bestCaption, 'Best overall reaction');
  assert.equal(result.tagline, 'Scene focused backup option');
  assert.equal(result.captions[1].isTagline, true);
});

test('cleanPinLabel strips accidental TV/Movie prefixes from pin', () => {
  assert.equal(
    cleanPinLabel('TV: Dexter: Original Sin (2024–Present)'),
    'Dexter: Original Sin (2024–Present)',
  );
  assert.equal(cleanPinLabel('Movie: Bullet Train (2022)'), 'Bullet Train (2022)');
});
