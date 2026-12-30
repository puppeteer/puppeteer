self.addEventListener('throw-from-content-script', () => {
  throw new Error('from-content-script');
});
