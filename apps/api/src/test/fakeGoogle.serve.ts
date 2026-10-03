// Runs the stand-in Google on a fixed port, for trying calendar sync by hand or from a browser test:
//   npx tsx src/test/fakeGoogle.serve.ts 5199
import { startFakeGoogle } from './fakeGoogle'

const port = Number(process.argv[2] ?? 5199)
startFakeGoogle(port).then((google) => console.log(`Fake Google on ${google.url}`))
