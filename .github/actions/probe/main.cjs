for (const k of Object.keys(process.env).filter(k=>k.startsWith("INPUT_")).sort()) console.log(k+"="+process.env[k]);
