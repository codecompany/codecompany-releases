globalThis.fetch = () => { throw new Error('Unexpected network call in offline test.'); };
