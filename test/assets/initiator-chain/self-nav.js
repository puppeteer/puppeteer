const n = Number(new URLSearchParams(location.search).get('n') ?? 0);
if (n < 5) {
  location.href = `./self-nav.html?n=${n + 1}`;
}
