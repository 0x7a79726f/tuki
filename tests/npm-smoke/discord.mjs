import { Client, Events, GatewayIntentBits, SlashCommandBuilder } from 'discord.js';

process.loadEnvFile(import.meta.dirname + '/.env');

const token = process.env.DISCORD_TOKEN;
const guildId = process.env.DISCORD_GUILD_ID;

const client = new Client({
    intents: [GatewayIntentBits.Guilds],
});

client.once(Events.ClientReady, async () => {
    console.log(`[discord] Logged in as ${client.user.tag}`);

    const guild = await client.guilds.fetch(guildId);

    await guild.commands.create(
        new SlashCommandBuilder().setName('ping').setDescription('Check bot latency').toJSON(),
    );

    console.log('[discord] Registered /ping');
});

client.on(Events.InteractionCreate, async (interaction) => {
    if (!interaction.isChatInputCommand()) return;
    if (interaction.commandName !== 'ping') return;

    console.log(`[discord] /ping from ${interaction.user.tag}`);

    const start = Date.now();

    await interaction.reply('Pong!');

    await interaction.editReply(
        `Pong!\nREST latency: ${Date.now() - start}ms\nGateway latency: ${client.ws.ping}ms`,
    );
});

client.on(Events.Error, console.error);
client.on(Events.Warn, console.warn);
client.on(Events.Debug, console.debug);

await client.login(token);
