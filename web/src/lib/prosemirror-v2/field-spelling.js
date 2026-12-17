// Native inline syntax may be wrapped; scalar/option spellings have stricter operations.
export const spelling = field => field.yaml ? "yaml" : field.codec || (field.fixed ? "fixed" : field.caption ? "caption" : field.option ? "option" : "native");
export const nativeField = field => Boolean(field) && !field.gap && spelling(field) === "native";
