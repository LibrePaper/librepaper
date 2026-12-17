/** Which generated neighboring sentinels exist for this fixture. */
export const fixtureAdjacency = beside => beside === true ? ["before", "after"] : beside === "before" ? ["before"] : [];
