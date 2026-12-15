import type { ThemeMode } from '../store/theme';

export interface AnnotationColorOption {
  id: string;
  label: string;
  background: string;
  surface: string;
  border: string;
  accent: string;
  text: string;
  darkBackground: string;
  darkHeaderBackground: string;
  darkBorder: string;
  darkText: string;
  darkMutedText: string;
}

export interface ResolvedAnnotationColors {
  background: string;
  surface: string;
  headerBackground: string;
  border: string;
  accent: string;
  text: string;
  mutedText: string;
}

export const ANNOTATION_COLOR_OPTIONS: readonly AnnotationColorOption[] = [
  {
    id: 'yellow',
    label: '奶油黄',
    background: '#FEF3C7',
    surface: '#FFFBEB',
    border: '#F59E0B',
    accent: '#D97706',
    text: '#78350F',
    darkBackground: '#261E10',
    darkHeaderBackground: '#332814',
    darkBorder: '#B45309',
    darkText: '#FEF3C7',
    darkMutedText: '#FDE68A',
  },
  {
    id: 'green',
    label: '薄荷绿',
    background: '#DCFCE7',
    surface: '#F0FDF4',
    border: '#22C55E',
    accent: '#16A34A',
    text: '#14532D',
    darkBackground: '#12261C',
    darkHeaderBackground: '#183426',
    darkBorder: '#2E8B57',
    darkText: '#DCFCE7',
    darkMutedText: '#A7F3D0',
  },
  {
    id: 'blue',
    label: '天空蓝',
    background: '#DBEAFE',
    surface: '#EFF6FF',
    border: '#3B82F6',
    accent: '#2563EB',
    text: '#1E3A8A',
    darkBackground: '#142238',
    darkHeaderBackground: '#1B2D4A',
    darkBorder: '#3B82F6',
    darkText: '#DBEAFE',
    darkMutedText: '#BFDBFE',
  },
  {
    id: 'purple',
    label: '薰衣草',
    background: '#EDE9FE',
    surface: '#F5F3FF',
    border: '#8B5CF6',
    accent: '#7C3AED',
    text: '#4C1D95',
    darkBackground: '#211A36',
    darkHeaderBackground: '#2B2246',
    darkBorder: '#7C5CFA',
    darkText: '#EDE9FE',
    darkMutedText: '#DDD6FE',
  },
  {
    id: 'pink',
    label: '樱花粉',
    background: '#FCE7F3',
    surface: '#FDF2F8',
    border: '#EC4899',
    accent: '#DB2777',
    text: '#831843',
    darkBackground: '#2E1826',
    darkHeaderBackground: '#3B1F31',
    darkBorder: '#C24D82',
    darkText: '#FCE7F3',
    darkMutedText: '#FBCFE8',
  },
  {
    id: 'slate',
    label: '雾灰',
    background: '#E2E8F0',
    surface: '#F8FAFC',
    border: '#64748B',
    accent: '#475569',
    text: '#0F172A',
    darkBackground: '#1E293B',
    darkHeaderBackground: '#273549',
    darkBorder: '#64748B',
    darkText: '#F1F5F9',
    darkMutedText: '#CBD5E1',
  },
];

export const STICKY_NOTE_COLORS = ANNOTATION_COLOR_OPTIONS.map((option) => option.background);
export const GROUP_FRAME_COLORS = ANNOTATION_COLOR_OPTIONS.map((option) => option.background);
export const STICKY_COLORS = STICKY_NOTE_COLORS;
export const GROUP_COLORS = GROUP_FRAME_COLORS;
export const DEFAULT_STICKY_COLOR = STICKY_NOTE_COLORS[0];
export const DEFAULT_GROUP_COLOR = GROUP_FRAME_COLORS[0];

function normalizeColor(color: string): string {
  return color.trim().toLowerCase();
}

export function getAnnotationColor(color: string | undefined): AnnotationColorOption {
  const value = normalizeColor(color ?? DEFAULT_STICKY_COLOR);
  const matched = ANNOTATION_COLOR_OPTIONS.find(
    (option) =>
      option.id === value ||
      normalizeColor(option.background) === value ||
      normalizeColor(option.surface) === value ||
      normalizeColor(option.border) === value,
  );

  if (matched) return matched;

  return {
    id: 'custom',
    label: '自定义颜色',
    background: color ?? DEFAULT_STICKY_COLOR,
    surface: color ?? DEFAULT_STICKY_COLOR,
    border: color ?? DEFAULT_GROUP_COLOR,
    accent: color ?? DEFAULT_GROUP_COLOR,
    text: '#0F172A',
    darkBackground: '#1E293B',
    darkHeaderBackground: '#273549',
    darkBorder: '#64748B',
    darkText: '#F1F5F9',
    darkMutedText: '#CBD5E1',
  };
}

/** Resolves theme-specific surface, border, and high-contrast text tokens for an annotation color. */
export function getAnnotationThemeColors(
  color: string | undefined,
  theme: ThemeMode = 'light',
): ResolvedAnnotationColors {
  const option = getAnnotationColor(color);
  if (theme === 'dark') {
    return {
      background: option.darkBackground,
      surface: option.darkBackground,
      headerBackground: option.darkHeaderBackground,
      border: option.darkBorder,
      accent: option.darkBorder,
      text: option.darkText,
      mutedText: option.darkMutedText,
    };
  }
  return {
    background: option.background,
    surface: option.surface,
    headerBackground: 'rgba(255, 255, 255, 0.5)',
    border: option.border,
    accent: option.accent,
    text: option.text,
    mutedText: option.text,
  };
}
