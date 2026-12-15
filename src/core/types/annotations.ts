import type { Point, Size } from './graph';

export interface StickyNoteAnnotation extends Point, Size {
  id: string;
  content: string;
  color: string;
  createdAt: string;
  updatedAt: string;
  author?: string;
  rotation?: number;
  zIndex?: number;
  [key: string]: unknown;
}

export interface GroupFrameAnnotation extends Point, Size {
  id: string;
  title: string;
  description?: string;
  color: string;
  collapsed: boolean;
  memberNodeIds: string[];
  memberStickyIds: string[];
  createdAt: string;
  updatedAt: string;
  zIndex?: number;
  [key: string]: unknown;
}

export interface ItemNoteAnnotation {
  content: string;
  author?: string;
  updatedAt: string;
  exportAsCodeComment?: boolean;
  [key: string]: unknown;
}

export type ItemNotes = Record<string, ItemNoteAnnotation>;
