# Soloveiko (Соловейко) — Ukrainian Lessons

A warm, gamified, zero-dependency web app for daily **Ukrainian ⇄ Italian ⇄ English** revision — built as a gift for Cristina.

## Features

- **🃏 Flashcards (SM-2 Spaced Repetition):** Due cards scheduled automatically with *Again / Hard / Good / Easy*, Web Speech pronunciation (`uk-UA` / `it-IT` / `en-US`), optional transliteration, and memory hints.
- **✍️ Deterministic Translation Sprint:** Practice in any direction (`IT → UK`, `UK → IT`, `EN → UK`, `UK → EN`, `IT → EN`) with normalization, synonym matching, and gentle Levenshtein typo tolerance (*“Almost! Check spelling”*).
- **⚡ Multiple-Choice Quick Quiz:** Relaxed 4-option warm-up rounds.
- **🧩 Sentence Builder:** Assemble Ukrainian phrase tiles in order from an Italian or English prompt.
- **🤖 AI Coach (Optional):** Open-ended writing challenges with two modes:
  - **Zero-key Copy Prompt:** Generates a friendly grading prompt you can paste into ChatGPT, Gemini, or Mistral Le Chat.
  - **Direct LLM Check:** Works with any OpenAI-compatible endpoint (Mistral API, OpenAI, or local Ollama on MacBook).
- **🔤 Cyrillic Alphabet Guide:** All 33 Ukrainian letters with sounds, examples, and audio playback.
- **📚 Deck & Anki Import/Export:** Paste or upload Anki `.txt`/`.tsv`/`.csv` exports to add custom cards, or export the full deck back to Anki TSV.
- **✨ Gamification:** Daily goal bar, streak counter, XP, cozy Ukrainian-themed levels, achievement badges, light/evening theme, and session confetti.

## Running on a MacBook (Local)

No `npm install` or build step required.

### Option A: One-click launcher
1. Double-click **`Start Ukrainian Lessons.command`**.
   - First time on macOS, you may need to right-click → **Open** (or run `chmod +x "Start Ukrainian Lessons.command"` once in Terminal).
2. Your browser will open `http://localhost:8765`.

### Option B: Terminal
```bash
python3 -m http.server 8765 --bind 127.0.0.1
```
Then visit `http://localhost:8765`.

## Hosting on GitHub Pages (Free)

Because this is a pure static app (HTML + CSS + ES modules JS):
1. Push this folder to a GitHub repository.
2. Go to **Settings → Pages → Source: Deploy from a branch → `main` / `/ (root)`**.
3. Open the published URL on any MacBook, iPad, or phone!

## Importing Anki Decks

In **Deck & Anki**:
- Paste or upload a `.txt`, `.tsv`, or `.csv` file (tab, comma, or semicolon auto-detected).
- Supported column layouts:
  - **2 columns:** `Ukrainian, English` (or `Italian`)
  - **3+ columns:** `Ukrainian, Italian, English[, Transliteration, Example UK, Example IT, Example EN]`
- Progress and custom cards are stored locally in `localStorage` (`soloveiko_state_v1`).

## Built With

- Orchestrated with **Gemini Helium** in Antigravity.
- Core modules generated via **OpenCode + Mistral** (`zai-glm-5-3`, `deepseek-v4-1-flash-1017`, `zai-glm-5-3-flash`).
