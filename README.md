# Ride To Us

A 3D night-ride game made as a gift. Ride through Bengaluru with your pillion on the back, collect the hearts to read the love notes, and arrive under the flower arch to a message waiting at the end.

**Play:** https://achu0987.github.io/Bike-Ride/

Built for phones first (touch zones + BRAKE / NITRO buttons), and works with a keyboard too (arrows or A/D, Space for nitro, Down to brake).

## Make it yours
Open `config.js` and change the names, date, love notes and final message. You can also set them from the link:

`https://achu0987.github.io/Bike-Ride/?to=Arjun&from=Meera&date=14%20February%202027`

## Run locally
`node serve.mjs` (or double-click `start.bat`), then open http://localhost:4400. No build step.

## Credits
- Motorcycle: "Street Motorcycle" by vinish.dev, CC BY 4.0 (https://vinish.dev/free-3d-models/)
- Rider and pillion: "Man in T-Shirt and Jeans" and "Woman Base Mesh" by Grab3D, CC0 (https://grab3d.com), textures resized and meshes simplified for the web. Her kurta, churidar and juttis are fitted shells generated in code (rig.js).
- Asphalt textures and sky photographs: Poly Haven, CC0 (https://polyhaven.com)
- Engine: three.js (MIT)
- City, traffic, trees and signs are modelled in code.
