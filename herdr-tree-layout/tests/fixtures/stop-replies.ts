// Final replies the first asks guard (a blocking reminder) wrongly flagged as asking the person.
// Trimmed excerpts of real coordinator and Main replies: only the text the heuristic reads.

export const FALSE_POSITIVES = {
  // macbook-d5 (Main), reporting a delivery test
  mainDeliveryReport: [
    "Yes, it worked, and fast. herdr-tree received your answer **245 milliseconds** after you sent it, pushed in with nothing typed into its terminal.",
    "**I didn't get this one.** I subscribed 4 seconds after you answered, and a new subscription doesn't pick up earlier answers. The next answer you give will test whether Main hears every answer.",
    "**A bug turned up.** Answer events show \"[redacted]\" in place of the asker's name.\n- **The fix:** herdr-tree's worker is passing those details to the server another way.\n- **Afterwards:** Main and the coordinators need one more quick restart. I'll give you the restart command again when it's ready.",
    "Until then, answers work. Just avoid those words in your replies, or expect them blanked out.",
  ].join("\n\n"),
  // macbook-d5 (Main), the second test
  mainSecondTest: [
    "Your answer to the second test reached me as an event **0.7 seconds** after you sent it (\"Both should get this\", on herdr-tree's A11). So I now hear every answer you give, and the herdr-tree coordinator gets the answers to its own asks.",
    "**One quirk:** each answer starts a short turn here, labelled as coming from the mcp-events plugin. Claude Code's own channels would put answers in more quietly, and that's next on herdr-tree's list.",
  ].join("\n\n"),
  // herdr-tree (coordinator), reporting the same test
  coordinatorReport: [
    "Your A10 answer, \"Got it, delivery works\", reached me 245 ms after you sent it. It woke my idle session with nothing typed into my terminal.",
    "- **Subscriptions:** Main, rokid and I are all subscribed. The next answer you give anyone will be the first live test that Main hears every answer.\n- **Bug:** event text arrives with names replaced by \"[redacted]\". The answer text is intact unless it contains one of those words.\n- **Fix in progress:** the worker will pass the identity as command arguments instead. When it's green I'll merge and push. Main and the coordinators then need one more restart.",
  ].join("\n\n"),
};
