# Voice triggers

Say a word and something happens: a sound, a scene, a chat message, blocks that disappear. On the
dashboard's **Voice Triggers** page you list words and pick the action they run.

It needs a speech-to-text server (`STT_URL`, see
[Environment variables](../install/environment-variables.md)). Your microphone goes there and nowhere
else, and what you said is not stored: not in the chat log, not in the run history.

## Use it

1. Make an action, on the **Actions** page.
2. On **Voice Triggers**, add a trigger: words, how to find them, and that action.
3. Type a sentence under **Try a sentence**. It says what would run, and runs nothing.
4. Press **Start listening** and keep the page open while you stream. The **Captions** page listens as well,
   so keep only one of the two open.

A sentence is read when you pause for a moment, or after 8 seconds. After that it takes as long as your
speech-to-text server needs. A server that loads its model on demand can need many seconds for the first
one, so press start a little before you need it.

## How words are found

| Setting | "sand" is in |
|---|---|
| Anywhere, also across words | "sand", "thousand", "it iS AND was" |
| As a whole word | "some sand, please" |
| Only when nothing else was said | "Sand." |

- The letters have to be in a row: "sad end" is not sand.
- The longest word wins: "sandstone" is not also sand, if both are in the list.
- Each word runs the action once per sentence, at most 10 in all.
- `oak_log = oak log, wood` listens for "oak log" and "wood" and passes `oak_log` on.
- **Never count these** leaves out words you do not want, such as "thousand".

In the steps of the action, `{word}` is the word that was found and `{said}` the whole sentence. Custom code
finds them in `event.data`. They only work in actions that a voice trigger runs.

## Example: say a block and it is gone

An action with one `minecraft.command` step (set up the Minecraft integration first):

```json
{ "command": "execute at YourPlayer run fill ~-15 ~-8 ~-15 ~15 ~7 ~15 minecraft:air replace minecraft:{word}" }
```

It takes the block away in a box of 31 by 16 by 31 around you. One command may change 32,768 blocks unless the
server says otherwise, and only parts of the world that are loaded, so "all sand" always means "around you".
**It cannot be undone:** try it in a world you have a backup of.

Words for the trigger, found **anywhere**:

```text
sand
sandstone
gravel
dirt
grass_block = grass
stone
cobblestone = cobble stone, cobble
deepslate = deep slate
andesite
diorite
granite
tuff
clay
mud
snow_block = snow
ice
packed_ice = packed ice
obsidian
netherrack = nether rack
glowstone = glow stone
oak_log = oak log, oak
birch_log = birch log, birch
spruce_log = spruce log, spruce
oak_planks = planks
oak_leaves = leaves
glass
bricks = brick
coal_ore = coal
iron_ore = iron
gold_ore = gold
diamond_ore = diamond
redstone_ore = red stone
lapis_ore = lapis
emerald_ore = emerald
tnt = t n t
water
lava
```
