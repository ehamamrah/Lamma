import { type Page, expect, test } from '@playwright/test';
import { hostMeeting, joinAsGuest, newPage } from './helpers';

/**
 * A speech recogniser with an English model to download and only an online
 * service for other languages, as in Chromium browsers. It "hears" one
 * sentence, so the test covers everything but the recognition itself.
 */
async function fakeSpeech(page: Page) {
  await page.addInitScript(() => {
    let english = 'downloadable';
    class Fake {
      lang = '';
      onresult: ((e: unknown) => void) | null = null;
      static available = (o: { langs: string[] }) =>
        Promise.resolve(o.langs[0] === 'en-US' ? english : 'unavailable');
      static install = () =>
        new Promise<boolean>((done) =>
          setTimeout(() => {
            english = 'available';
            done(true);
          }, 1_500),
        );
      start() {
        const transcript = this.lang === 'ar' ? 'مرحبا بالجميع' : 'hello everyone';
        const result = Object.assign([{ transcript }], { isFinal: true });
        setTimeout(() => this.onresult?.({ resultIndex: 0, results: [result] }), 500);
      }
      stop() {}
      abort() {}
    }
    Object.assign(window, { SpeechRecognition: Fake, webkitSpeechRecognition: Fake });
  });
}

test('captions: model download, then another language once allowed', async ({ browser }) => {
  const host = await newPage(browser, { locale: 'en-US' });
  await fakeSpeech(host);
  const url = await hostMeeting(host);
  const guest = await newPage(browser);
  await fakeSpeech(guest); // the real API crashes headless Chromium
  await guest.addInitScript(() => localStorage.setItem('lamma.captions.speak', 'fr-FR'));
  await joinAsGuest(guest, url, 'Guest Gus');

  await host.getByRole('button', { name: 'Captions' }).click();
  await host.getByRole('switch', { name: 'Captions for everyone' }).click();
  await host.getByRole('button', { name: 'Download speech model' }).click();
  await expect(host.getByRole('button', { name: 'Downloading…' })).toBeDisabled();
  await expect(host.getByText('on this device.', { exact: false })).toBeVisible();
  const captions = guest.getByLabel('Live captions');
  await expect(captions).toContainText('hello everyone');

  // Nothing goes to the online service until the speaker agrees.
  await host.getByLabel('I speak').selectOption('ar');
  await host.getByRole('button', { name: 'Allow for this meeting' }).click();
  await expect(host.getByText("your browser's online service", { exact: false })).toBeVisible();
  await expect(captions).toContainText('مرحبا بالجميع');
});
