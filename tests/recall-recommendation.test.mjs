import assert from 'node:assert/strict';
import test from 'node:test';
import { recommendFamiliarity } from '../src/recallRecommendation.ts';

test('recall uses unrounded error rates and the one-edit limit', () => {
  for (const [edits, total, level] of [
    [0, 1, '可默写'], [1, 50, '可默写'], [1, 49, '熟'], [2, 100, '熟'],
    [9, 100, '熟'], [1, 10, '半熟'], [3, 10, '半熟'], [31, 100, '生'], [12, 10, '生'],
  ]) assert.equal(recommendFamiliarity(0, edits, total), level);
});

test('recall prioritizes multiple peeks or high error rates over a single peek', () => {
  assert.equal(recommendFamiliarity(1, 0, 50), '半熟');
  assert.equal(recommendFamiliarity(1, 3, 10), '半熟');
  assert.equal(recommendFamiliarity(1, 4, 10), '生');
  assert.equal(recommendFamiliarity(2, 0, 50), '生');
});
