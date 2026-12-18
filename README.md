# Lily · Bud to Bloom 🌷

A 3D lily that grows from a tiny green bud to full bloom, right in your browser.

**Live:** https://thecurioustab.github.io/lily-solo/

## Run it on your computer

Double-clicking `index.html` will **not** work: the browser blocks the 3D script on pages opened straight from a folder, so you'll only see the title and buttons. Open it through a small local server instead:

1. **Download the files**: click the green **Code** button on this page → **Download ZIP**, then unzip it.
2. **Install Python** if you don't have it: [python.org/downloads](https://www.python.org/downloads/). On Windows, tick **"Add Python to PATH"** during setup.
3. **Open a terminal in the unzipped folder**:
   - **Windows:** open the folder, click the address bar, type `powershell` and press Enter.
   - **Mac:** right-click the folder → **New Terminal at Folder**.
4. **Start the server**:
   ```
   python -m http.server 8000
   ```
   (On a Mac, use `python3` if `python` isn't found.)
5. **Open** http://localhost:8000 in your browser.

You need an internet connection, because the 3D engine (Three.js) loads from the web.

To stop the server, go back to the terminal and press `Ctrl + C`.

## Controls

- **Drag** to look around, **scroll** to zoom
- **1–6** or the buttons at the bottom: jump to a growth stage
- **Space**: pause / play
- **N** or **New lily**: grow a different lily
