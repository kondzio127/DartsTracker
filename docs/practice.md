# Around the Clock practice

Open **Practice Arena** from Home and choose **Play** on Around the Clock. Standard and Classic share setup but keep separate sessions. Classic retains its numbered maximum, including 25 and custom values above 20. Standard practice, Classic and X01 can each have an unfinished session at the same time. Resume practice or winning-dart review from the Arena. Choose **How to play** for the optional tutorial.

The four Standard tutorial slides let you try the target sequence, scoring rings, player rotation and the winning dart. Use Back and Next, swipe horizontally, or use the left and right arrow keys on the web. The demonstrations stay inside the tutorial.

Standard practice records 1 through 20 in order and accepts any scoring ring of the current number. Each player has three recorded attempts per turn and an independent target. Grid and Dartboard record the actual landing. **Miss** in Grid and Dartboard records an explicit miss. Quick records **Hit target** or **Missed target**. A missed target leaves the exact landing unknown. The visible Grid supports keyboard entry. Practice Preferences stores the default input, dartboard mode and highlighting on this device. The live input selector changes the current screen.

Pause keeps the game available in the Arena. Abandoning, including when replacing an unfinished board session, keeps the attempts in Practice History. When a player finishes, **Undo winning dart** remains available on the editable results screen across restarts until **Done**. History details are read-only.

## Saved data

AsyncStorage still owns the version-4 game envelope. The optional `practice` payload supports versions 1 and 2. A payload upgrades to version 2 when a Quick outcome is first accepted and stays at version 2 after Undo. A session ID is stable across pause, result review and Undo. Attempt ordinals increase within the session and can have gaps after Undo. Each accepted attempt retains its player and previously active intended target. Grid and Dartboard store the source and actual landing. Quick has a reported outcome with no landing or source. Screen positions are temporary UI data. Classic aggregates remain in their original fields. UI defaults live in a separate `darts-tracker-practice-preferences-v1` key.

Overall and per-target hit accuracy use known outcomes from all three inputs. Detailed-entry accuracy, miss counts, neighbouring errors and the landing distribution use known detailed entries. Results show detailed-landing coverage alongside those metrics.

Expand **Performance details** for the target-hit accuracy ring, darts per completed target, and the numbered target grid. The bar in each cell shows its verified hit rate. An empty solid track represents 0%, and a dash and dashed track indicate unavailable accuracy. Select a number to see its hit and attempt counts. Expand **Quick outcomes** for reports and **Landing distribution** for detailed entries, including the optional exact landing list.

Practice and X01 use the same serialized storage writer. Save status refers to the current practice snapshot. After a storage rejection the writer checks the saved envelope before acknowledging the write. When verification fails, retry writes the latest snapshot without replaying the attempt. A restart can only restore the durable snapshot. Unrecognised or inconsistent practice payloads are kept and blocked from editing while the rest of the version-4 envelope remains accessible.

**Same-install downgrades are unsupported.** The first Standard practice build treats version 2 as read-only and preserves the raw payload. Earlier pre-practice builds can read the version-4 envelope and then discard `practice` on their next save. The isolated persistence test reproduces that behaviour using synthetic data and the previous allowlist.
