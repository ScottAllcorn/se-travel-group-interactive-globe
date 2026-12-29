export const BOOTSTRAP_ACCOUNTS = [
  {
    username: "demo",
    role: "customer" as const,
    displayName: "Demo Client",
    passwordHash: "$argon2id$v=19$m=19456,t=2,p=1$CjZSV6cMoGdMEBF3N4Tlvw$m0tn8D7UmINZJmcIeTqmhxdXHpcvxL3UaK7+o3Dp4zk",
  },
  {
    username: "scott",
    role: "admin" as const,
    displayName: "Scott",
    passwordHash: "$argon2id$v=19$m=19456,t=2,p=1$a0zsdXi64BKos8bVHkGAHw$1qYChZ/fga57m9WQDFILiNuicJfEDRS4pyPnfjxdgWU",
  },
  {
    username: "erien",
    role: "admin" as const,
    displayName: "Erien",
    passwordHash: "$argon2id$v=19$m=19456,t=2,p=1$MPco2YHfLatk1YzhtQfhVA$rcPKoJDdUobhZqWoh2ayOYkm5K7QeE19oT1XYlmV6Og",
  },
];
