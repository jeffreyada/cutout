# Cutout

Free background remover, image converter and image compressor that runs entirely in your browser. No account, no watermark, no paywall, and your photos never leave your device.

**Live site:** https://jeffreyada.github.io/cutout/

## What it does

- Removes the background from a photo and lets you drop in a solid color behind the subject.
- Converts images between JPG, PNG and WebP.
- Shrinks image files by lowering quality or size.
- Compares before and after with a slider.

## How it works

Background removal uses the open-source [imgly background-removal](https://github.com/imgly/background-removal-js) model, which runs locally through WebGPU when your browser supports it and falls back to the CPU otherwise. Converting and compressing use the browser's canvas. Nothing is uploaded.

## Run it yourself

    git clone https://github.com/jeffreyada/cutout.git
    cd cutout
    npm install
    npm run dev

Build for production with `npm run build`.

## Status

This is the final planned update. The site stays online, and I fix serious bugs when I can, but expect few or no new features.

## Support

Cutout is free. If it helped you, you can [donate on Ko-fi](https://ko-fi.com/jeffreyada).

## Credits

Sample photo by Ray Hennessy on Unsplash. Background removal model by imgly, under its own license.
