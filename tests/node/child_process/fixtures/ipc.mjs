process.on('message', (message) => {
    process.send(message);
    if (message === 'last') process.disconnect();
});
