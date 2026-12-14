import assert from 'node:assert/strict';
import test from 'node:test';
import { sanitizeSocialText } from '../ai.service.js';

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
