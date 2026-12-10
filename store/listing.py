# Generates listing.txt and checks every field against App Store Connect's character limits.
F = {
 'App name (max 30)': 'NapMask',
 'Subtitle (max 30)': 'Noise masks for nap time',
 'Promotional text (max 170)': 'Pick the noise in your way, or measure your space. NapMask plays a steady mask shaped to cover it, with a nap timer that fades out.',
 'Keywords (max 100, comma separated, no spaces after commas)': 'sound masking,white noise,pink noise,brown noise,timer,traffic,rumble,room,frequency,spectrum,custom',
 'Copyright': '2026 Danny Cancino',
}
DESC = """Some noises get through because they stand out. A passing truck, a neighbor's TV, a dripping tap: each one has a pitch range, and it is noticed when nothing else is sounding at that pitch. NapMask plays a steady mask built to put energy in the same range, so the noise stands out less.

Pick the mask by what it covers, not by how it sounds. A pleasant track like rain can fail if it has nothing where your noise lives.

FREE
- Traffic mask: a steady low rumble that covers road noise, with the frequency shape it plays shown on screen
- Nap timer from 10 to 90 minutes, or no timer. The mask fades out at the end
- Keeps playing with the screen locked, and plays with the silent switch on
- No account, no ads, no tracking

ONE-TIME UNLOCK
- Custom: five sliders to shape your own mask
- Measure your space: hold your phone where you will nap, let it listen to the noise once, and NapMask builds a mask shaped to what it heard. This is how you cover noise the Traffic mask does not
- Pay once. No subscription

PRIVACY
The microphone is used only when you tap Measure your space. The audio is analyzed on your phone and thrown away. Only a 24-band frequency shape is kept, on your phone, and you can delete it any time. Nothing is sent anywhere.

GOOD TO KNOW
- Best through a speaker with full frequency response. Many small speakers, including phone speakers, are weak at low frequencies, and traffic lives there. Headphones also work if you can nap in them.
- A mask makes a steady or repeating noise less noticeable. It will not completely hide a very loud sound.
- The mask shapes come from general acoustics and are starting points, not guarantees. They have not been tested on sleepers. Tune by ear.
- NapMask does not sound an alarm. Set one on your phone.
- NapMask is not a medical device and makes no health claims.
- Long, loud playback can damage hearing. Keep the level low."""
IAP = {
 'Reference name': 'Unlock Custom and Measure',
 'Product ID': 'com.grumpypotato.napmask.unlock',
 'Type': 'Non-Consumable',
 'Price': 'USD 4.99 (pick the matching price in App Store Connect)',
 'Display name (max 30)': 'Custom + Measure unlock',
 'Description (max 45)': 'Custom sliders and room measurement',
}
NOTES = """NapMask has no login or account. No demo credentials are needed.

Microphone: used only when the reviewer taps "Measure your space". It analyzes the audio on the device, discards it, and keeps only a 24-band frequency shape in local storage. No audio is recorded to disk or sent anywhere. The app makes no network requests of its own.

To test the unlock: the Traffic mask plays for free. "Custom" and "Measure your space" show an "Unlock for $4.99" button and a "Restore purchase" button. Purchase with a sandbox account to unlock both. Restore purchase also unlocks them for an Apple ID that already bought it.

To test Measure your space: tap it near any steady noise (a fan, running water or another device playing noise), wait at least 5 seconds, then tap "Stop and build mask". In a silent room it reports that it heard almost nothing.

Background audio: the app plays its mask with the screen locked so a nap is not interrupted. This is the only reason for the audio background mode."""
LIM = {'App name (max 30)':30,'Subtitle (max 30)':30,'Promotional text (max 170)':170,'Keywords (max 100, comma separated, no spaces after commas)':100,'Display name (max 30)':30,'Description (max 45)':45}
bad = 0
out = []
for k, v in F.items():
    n = len(v); lim = LIM.get(k); flag = '' if lim is None or n <= lim else '  <-- OVER'
    if flag: bad += 1
    out.append(f'{k}: {v}\n   [{n} characters]{flag}\n')
if len(DESC) > 4000: bad += 1
out.append('Description (max 4000) [%d characters]:\n%s\n' % (len(DESC), DESC))
out.append('Category suggestion: Utilities (primary). Your call.\nAge rating: 4+ (answer "None" to every content question).\nPrice: Free. In-app purchase below.\nApp Privacy: Data Not Collected.\n')
for k, v in IAP.items():
    lim = LIM.get(k); n = len(v)
    if lim and n > lim: bad += 1
    out.append(f'IAP {k}: {v}' + (f'  [{n}/{lim}]' if lim else ''))
out.append('\nApp Review notes:\n' + NOTES)
open('listing.txt', 'w').write('\n'.join(out) + '\n')
print('\n'.join(l for l in out if '[' in l and 'characters' in l or 'IAP' in l))
print('PROBLEMS:', bad)
