export const getEnv = (name, fallback = undefined) => process.env[`YNDEV_${name}`] ?? process.env[name] ?? fallback;
