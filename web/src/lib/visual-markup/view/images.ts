import { Facet } from '@codemirror/state';

type ImageFetcher = (resolvedPath: string, src: string) => Promise<string | null>;

export interface ImageResolver {
  currentPath(): string;
  resolve: ImageFetcher;
}

export const imageResolver = Facet.define<ImageResolver, ImageResolver | null>({
  combine: values => values[0] ?? null
});

export function isExternal(src: string): boolean {
  return /^(https?:|data:|blob:)/i.test(src);
}

export function resolveImagePath(currentPath: string, src: string): string {
  if (src.startsWith('/')) return src;

  const directory = currentPath.slice(0, currentPath.lastIndexOf('/') + 1);
  const parts: string[] = [];

  for (const segment of `${directory}${src}`.split('/')) {
    if (segment === '.' || segment === '') continue;
    if (segment === '..') parts.pop();
    else parts.push(segment);
  }

  return `/${parts.join('/')}`;
}
