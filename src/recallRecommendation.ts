import type { Familiarity } from './types';

// Count individual edits before the diff groups adjacent omissions for display.
export function recommendFamiliarity(views: number, edits: number, referenceLength: number): Familiarity {
  if (!referenceLength || views >= 2 || edits * 100 > referenceLength * 30) return '生';
  if (views === 1 || edits * 100 >= referenceLength * 10) return '半熟';
  if (edits <= 1 && edits * 100 <= referenceLength * 2) return '可默写';
  return '熟';
}
