/**
 * @license
 * Copyright 2026 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */
// Wait for the message from the extension to replay.
// You can also provide static content via the HTML page
// or have a different workflow around the events.

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  localStorage.setItem('recording', request);
  main();
});

const initHTML = document.body.innerHTML;

async function main() {
  const recording = JSON.parse(localStorage.getItem('recording'));
  // Dummy auth flow. Please use the best practices for authenticating users.
  const token = localStorage.getItem('token');
  if (!token) {
    document.body.innerHTML = `
            <form>
                Name: <input name=name>
                Password: <input name=password type=password>
                <input type=submit>
            </form>
        `;
    document.querySelector('form').onsubmit = event => {
      event.preventDefault();
      fetch('http://example.com', {mode: 'no-cors'})
        .then(response => {
          localStorage.setItem('token', 'token');
          main();
        })
        .catch(err => {
          return console.log(err);
        });
    };
    return;
  }

  document.body.innerHTML = initHTML;
  document.querySelector('button').addEventListener('click', () => {
    localStorage.removeItem('token');
    main();
  });

  // Emulating replay
  document.querySelector('#recording').innerHTML =
    `Running ${recording.title}<br>`;
  for (let i = 0; i < recording.steps.length; i++) {
    document.querySelector('#recording').innerHTML +=
      `Running step ${i}: ${JSON.stringify(recording.steps[i])}<br>`;
    await new Promise(resolve => {
      return setTimeout(resolve, 1000);
    });
  }
}
