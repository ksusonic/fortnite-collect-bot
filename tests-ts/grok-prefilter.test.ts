import { expect, it } from "vitest";
import { mayConcernGathering } from "../src/bot/services/grok-prefilter";

it.each([
  "Классный фильм посмотрел",
  "ахахаха",
  "Доброе утро",
  "🔥",
  "Крутая фотка",
])("ignores unrelated messages: %s", (text) =>
  expect(mayConcernGathering(text)).toBe(false),
);
it.each([
  "зашёл",
  "отошёл на двадцать минут",
  "я в лобби",
  "всё-таки буду",
  "я с вами",
  "присоединюсь",
  "наверное в девять",
  "не сегодня",
  "после работы",
  "через час",
  "готов",
  "Го",
  "19:30",
  "не успею",
  "не приду",
  "да",
])("keeps possible gathering intents: %s", (text) =>
  expect(mayConcernGathering(text)).toBe(true),
);
