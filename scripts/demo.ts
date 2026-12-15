import { createDemo } from "../src/demo";

const port = Number(process.env.PORT) || 3000;
const demo = await createDemo({ port });
demo.app.listen(port, () => {
  console.log(`\nDemo running: open http://localhost:${port}`);
  console.log('Click "Sign in with LinkedIn" (it is pretend: no account needed). Press Ctrl+C to stop.');
  console.log("Nothing is posted anywhere, and everything is forgotten when you stop it.\n");
});
