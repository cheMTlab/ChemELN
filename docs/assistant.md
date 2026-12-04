# Local AI assistant (offline)

CheMTlab can use a **language model running on your own server**, so no notebook data leaves the institution. The assistant is **off by default**.

## What it does
- **From anywhere**: type a question into the search bar at the top and press Enter (questions such as "which…", "how much…" or anything ending in "?" go to the assistant), click the ✦ in the search bar, or pick "Ask the lab assistant" in the Ctrl/Cmd+K finder.
- **Chat**: the ✦ button on every page. Questions such as "Which of my experiments used Pd(PPh3)4?", "Do we have dry THF?", "How many mg is 2.5 mmol of benzoic acid?" or "Summarise my Suzuki screen". The model answers by calling CheMTlab **tools** that search notebooks, read an experiment, search the inventory, look up compounds, compare supplier prices, search by structure (SMILES), estimate rotation barriers, list orders, summarise screens and calculate. The tools always run **with the asking user's permissions**, and the answer shows which tools were used.
- **Quick actions on an experiment**: summary for a group meeting, procedure draft in Supporting-Information style, safety review, suggested next experiments. All of these are drafts to check.

## Enabling it (administrators)
```
docker compose --profile ai up -d
docker compose exec ollama ollama pull qwen2.5:7b-instruct
```
In `.env`:
```
CHEMTLAB_AI_PROVIDER=ollama
CHEMTLAB_AI_URL=http://ollama:11434
CHEMTLAB_AI_MODEL=qwen2.5:7b-instruct
```
- **Models**: any Ollama model that supports tool calling works, for example `qwen2.5`, `llama3.1` or `mistral-nemo`.
- **Hardware**: a GPU with 8 GB or more makes answers fast; a CPU works, but slowly.
- **Other servers**: llama.cpp, vLLM and LM Studio are supported through `CHEMTLAB_AI_PROVIDER=openai`, which uses their OpenAI-compatible API.
- **Privacy**: CheMTlab refuses to send data to a model server outside the local network unless `CHEMTLAB_AI_ALLOW_REMOTE=true`.

**Without Docker** (a workstation or a small lab server): install Ollama from ollama.com, run `ollama pull qwen2.5:7b-instruct`, and set `CHEMTLAB_AI_URL=http://localhost:11434`. For administrators, the ✦ button stays visible when the assistant is off or the model server is not running, and it shows the steps that are still missing.

## If answers look wrong or slow
- **Wrong numbers** were traced to the amount calculator: models write purity as a fraction (`1`, `0.98`) or a percentage (`100`, `98`), and a fraction used to be read as a percentage, making masses 100× too large. The calculator now reads both and also takes molarity × volume for solutions; its result carries a ready-made `answer` ("7.305 g (125 mmol)") that the model is told to quote, so mg and g are not confused.
- **The first question after a restart is slow** (about 30–60 s for a 7B model on a CPU): the model is loaded and the prompt cache is filled. The panel warms the model up when it opens; later questions reuse the cache. A GPU makes it a few seconds.
- **Check the set-up**: administrators and root see the model, whether it is running and whether it is local under *Instance & branding*.
