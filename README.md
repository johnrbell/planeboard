# Plane board

A flip board that names the planes you can see out of your own window. You draw the view once, on a map, and it only shows planes that are inside it, above the rooftops, and close enough to see.

![The board flipping between planes](docs/board.gif)

## Try it

You need [Node](https://nodejs.org) 20.11 or newer. There is nothing to install and no keys to get.

```
npm start
```

It prints the address of the board, the address for drawing your view, and a PIN. On a Mac or a PC that manages its own Wi-Fi, the Wi-Fi setup below is left out. (On Windows, run `node app/server.mjs` with `PORT` set to 8080.)

## Draw your view

Open `/admin/view` and enter the PIN.

**Place the window.** Zoom to your building and tap the window, or paste its coordinates. Drag **L** and **R** to the edges of what you can see, and set how high up you are.

![A map with the view drawn across Manhattan from a park in Queens](docs/map.png)

**Draw the rooftops.** The strip shows the view from the window, with the planes that are there right now. Yellow ones should be visible, grey ones are hidden. You can lay a photo behind it and trace it. The photo never leaves your browser.

**Add landmarks**, so the board can say `OVER CHRYSLER`.

![The skyline strip with live planes, and the landmark list](docs/skyline.png)

Look out of the window while you do it. If you can see a plane that is grey on the strip, or can't see a yellow one, adjust the line.

The example is Gantry Plaza State Park in Queens, looking at Manhattan.

## Your location stays private

- The view is saved in `~/.config/planeboard/config.json` on the board, readable only by its user. It is never in the code.
- A downloaded view file holds your exact location. Landmark directions alone can be enough to work it out. `.gitignore` covers `*.local.json` and `planeboard-view*.json`; don't commit one under another name.
- Your coordinates are sent to the flight feeds and the US weather service, because that is how they know which planes and weather to return. The map loads from OpenStreetMap.
- Anyone on your network can open the board and `/api/debug`. Changing anything needs the PIN. Don't put the server on the open internet.

## Make it a wall board

Any small PC with a screen works. It needs a Wi-Fi card or a network cable. Setup takes the whole computer over, so use a spare one.

### Install it

1. Install Debian with no desktop. Turn on "SSH server", and make sure your user can use `sudo`. Connect it to the internet for the install.
2. In the PC's BIOS, set it to power on after a power cut, if it has that setting.
3. From your own computer, in this folder:

   ```
   FIRST=1 ./deploy/deploy.sh you@address
   ssh -t you@address bash planeboard/app/deploy/setup.sh
   ```

4. Restart it. From now on it boots straight to the board and is called `planeboard` on your network.

Later updates are `./deploy/deploy.sh`.

### First start: get it on the Wi-Fi

If the board has had no network for about 90 seconds, it makes its own Wi-Fi network and puts this on its screen. The password and PIN are made up by each board the first time it starts. The ones in these pictures are examples.

![Setup screen with two QR codes](docs/setup-wifi.png)

1. **Scan the first QR code** with your phone's camera to join `PlaneBoard-Setup`. Or join it by hand with the password on the screen.
2. **The setup page should open by itself.** If it doesn't, scan the second QR code or go to `10.42.0.1/admin`. Your phone may say this network has no internet. That's expected, so stay connected.
3. **Type the PIN** from the screen.
4. **Pick your Wi-Fi, type its password, and press Connect.** Use "Other network..." for a hidden one.

<img src="docs/setup-phone.png" width="300" alt="Choosing a Wi-Fi network on a phone">

Your phone then drops off the setup network, because the board has left it to join yours. Watch the board's screen. If the password was wrong, the setup screen comes back and says so.

With a network cable plugged in, the board skips all this.

### Then draw the view

Once it is online, the board asks for its view. Put your phone back on your normal Wi-Fi, scan the code, type the PIN, and [draw your view](#draw-your-view).

![The board asking for its view, with a QR code](docs/setup-view.png)

To load a view from a file instead, save it as `view.local.json` in this folder before deploying. A view drawn on the admin page wins over the file.

### Later on

- **Change the Wi-Fi or the view:** go to `http://planeboard.local/admin` from a phone on the same network.
- **Moved house, or new router:** turn it on and wait. The setup screen comes back after about 90 seconds.
- **After a power cut:** if the router is slow to return, the setup screen may appear for a while. The board retries its saved networks every 5 minutes and goes back to the planes by itself.
- **Forgot the PIN:** `ssh you@planeboard.local cat .config/planeboard/config.json`. Five wrong tries lock it for a minute.
- **Your network isn't in the list:** the list is made just before the setup network starts. Use "Other network..." or restart the board.
- **Won't work:** networks that need a company login, a web sign-in page (hotels), or WEP.

## Run it on Cloudflare instead

Paste `app/worker.js` into a Worker and add a secret named `VIEW` with the contents of a downloaded view file. There is no admin page there, so draw the view with `npm start` first.

## Where the data comes from

Planes: [adsb.fi](https://adsb.fi), then [adsb.lol](https://adsb.lol) if that fails. Routes: [adsbdb](https://www.adsbdb.com). Weather: the US National Weather Service, so outside the US the board leaves weather out. These are free services run for personal use. Check their terms before using this for a business.

The map is [Leaflet](https://leafletjs.com) (BSD 2-Clause, in `app/vendor/`) with [OpenStreetMap](https://www.openstreetmap.org/copyright) data.

## Tests

```
npm test
```

## License

[MIT](LICENSE). Leaflet and the Roboto Condensed font keep their own licenses, which are in `app/vendor/`.
