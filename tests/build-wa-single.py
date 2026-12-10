# Rebuilds supabase/functions/whatsapp-webhook-single/index.ts (one file to paste into the Supabase editor).
import re, os
R=os.path.join(os.path.dirname(__file__),'..'); d=R+'/supabase/functions/whatsapp-webhook/'
L=open(d+'logic.ts').read(); F=open(d+'flow.ts').read(); I=open(d+'index.ts').read()
F=re.sub(r"import \{[^}]*\} from './logic\.ts';\n","",F)
I=I.replace("import { verifySignature, messagesOf } from './logic.ts';\n","").replace("import { handleMessage, sweep, type Deps } from './flow.ts';\n","")
hdr,body=I.split("import { createClient } from 'npm:@supabase/supabase-js@2.45.4';\n")
out=("// ONE-FILE COPY for pasting into the Supabase dashboard editor (built from whatsapp-webhook/logic.ts + flow.ts + index.ts).\n"
     "// Edit the three files in ../whatsapp-webhook, not this one; rebuild with tests/build-wa-single.py.\n"
     + hdr + "import { createClient } from 'npm:@supabase/supabase-js@2.45.4';\n\n// ---- logic.ts ----\n" + L + "\n// ---- flow.ts ----\n" + F + "\n// ---- index.ts ----\n" + body)
assert "from './" not in out
open(R+'/supabase/functions/whatsapp-webhook-single/index.ts','w').write(out)
