---
id: photo-select-pair-reading
title: Can you tell who kept a photograph?
kind: method
status: maintained
visibility: public-safe
sensitivity: low
last_reviewed: 2026-12-28
canonical_path: wiki/pair-reading.md
summary: Predict split votes before reading the reasons, then return to the original ten.
relations: [{type: uses_method, target: photo-select-paired-finder, href: ../docs/specs/paired-finder.md, context: Check the Level 1 reading protocol.}, {type: related_to, target: photo-select-pair-finder, href: pair-finder.md, context: See where a split vote goes.}]
---

# Can you tell who kept a photograph?

Start with three pictures from the same ten. One advanced on both votes. One needed Luna. One needed Meta. Cover the reasons. Write down your choices and the detail that led you to each one. Which photograph would you hang?

## Three questions for the edit

- **Both keep.** Can you see a relationship at once? Look from the speaker to someone listening. Does the picture say something different if you cover the listener?
- **Luna only.** What would the sequence lose without this frame? A diagram may explain the work that brought a room together. Look for the opposite case too, where Luna passes over a picture because its connection to the project is unclear.
- **Meta only.** Would this frame hold up on its own? Follow the direction of a gesture or the way a light divides the frame. Look for a counterexample where Meta keeps a difficult picture for its documentary detail.

Treat these as guesses. The same subject can receive all three decisions. Ask which other image in the ten already does a similar job. If both readers want one image of a subject but choose different frames, the union keeps two. Compare those frames together in the next edit.

## Would the same photograph get the same vote?

Look for copies with identical bytes in different groups. Count a change from both keep to Luna only separately from a change that sends a photograph to the aside folder. The first changes the explanation of the edit. Only the second changes which copy advances. Compare the labels, position in the ten, alternatives and reasons. Even an exact file match leaves several explanations open, including variation between calls.

## After the reveal

Check each explanation against its own picture **and** the neighboring pictures. A decision can name the right file while describing another scene. Record that mismatch separately. Keep the votes intact. Never use a reason as a verified caption.

Use [the protocol](../docs/specs/paired-finder.md#compare-the-three-kinds-of-keep) to separate a visual test from counts across the whole checkpoint. Follow a [split vote into the next level](pair-finder.md). An agreement rate measures how often two readers agree. Human editors decide what deserves a second look.

The [snapshot evaluator](../evals/pair-reading.mjs), [offline contact sheet](../evals/pair-sheet.mjs), [synthetic checks](../tests/pairReading.test.js) and [operator skill](../skills/verify-luna-meta/SKILL.md) travel with the repository. The photographs and returned language stay with the photographer.
