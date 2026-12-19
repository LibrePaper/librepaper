import { EditorState } from '@codemirror/state';
import { WidgetType } from '@codemirror/view';
import { Language, WidgetKind } from '../core/language';
import { Token } from '../core/tokens';


export interface WidgetContext {
  token: Token;
  source: string;
  state: EditorState;
  language: Language;
}

type WidgetFactory = (context: WidgetContext) => WidgetType | null;

const factories = new Map<WidgetKind, WidgetFactory>();

export function registerWidget(kind: WidgetKind, factory: WidgetFactory): void {
  factories.set(kind, factory);
}

export function createWidget(kind: WidgetKind, context: WidgetContext): WidgetType | null {
  const factory = factories.get(kind);
  return factory ? factory(context) : null;
}
