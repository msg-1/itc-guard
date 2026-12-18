import { Link } from 'react-router-dom';
import { useAuth } from '../auth.jsx';

const FEATURES = [
  ['Matches like a CA would', 'Reads invoice numbers the way suppliers really write them: "INV/24-25/0042" equals "INV-42". It catches typos, swapped digits, date slips, rounding and GSTIN mistakes, and says why for every document.'],
  ['Shows the money', 'Rupees of ITC at risk, claimable credit, and credit-note reversals for every client, every month. Ranked so the biggest problems come first.'],
  ['Deadlines that cost money', 'Flags invoices about to hit the Section 16(4) cut-off and unpaid bills crossing 180 days (Rule 37) before they turn into interest.'],
  ['IMS decisions, explained', 'For every document in GSTR-2B: accept, keep pending or reject, with the reason. No more guessing in the Invoice Management System.'],
  ['Chase suppliers in one click', 'A ready-to-send email or WhatsApp per supplier listing exactly which invoices to report or correct, with follow-up tracking.'],
  ['Client-ready Excel', 'A 7-sheet workbook your client can understand: summary, missing, mismatches, IMS actions and supplier list.'],
];

export default function Landing() {
  const { user } = useAuth();
  return (
    <div className="landing">
      <section className="hero">
        <p className="eyebrow">For CA firms, tax practitioners and finance teams</p>
        <h1>Stop losing input tax credit to GSTR-2B mismatches.</h1>
        <p className="lead">Upload GSTR-2B and the purchase register. In seconds, ITC Guard matches every invoice, shows the rupees at risk, tells you what to do in IMS and writes the message to each supplier.</p>
        <div className="row center">
          <Link to={user ? '/dashboard' : '/signup'} className="btn big">{user ? 'Go to clients' : 'Start free'}</Link>
          {!user && <Link to="/login" className="btn big secondary">Log in</Link>}
        </div>
        <p className="muted small">Free for 2 clients · Sample client included · No card needed</p>
      </section>
      <section className="features">
        {FEATURES.map(([title, text]) => <div key={title} className="card"><h2>{title}</h2><p>{text}</p></div>)}
      </section>
      <section className="card how">
        <h2>How it works</h2>
        <ol>
          <li>Download GSTR-2B JSON from the GST portal and export the purchase register from Tally, Zoho, Busy or Excel.</li>
          <li>Upload both. Columns are detected automatically, and bad rows are listed with row numbers instead of failing the file.</li>
          <li>Work the list: fix the books, chase suppliers, take IMS actions, and export the report for your client.</li>
        </ol>
      </section>
      <section className="pricing">
        <div className="card plan"><h3>Free</h3><p className="price">₹0</p><p>2 client GSTINs, every feature.</p></div>
        <div className="card plan featured"><h3>Pro</h3><p className="price">₹4,999<span className="muted small"> / year</span></p><p>Unlimited client GSTINs. Less than one avoided interest notice.</p></div>
      </section>
      <p className="muted small disclaimer">ITC Guard is a working aid. Verify results and apply professional judgement before filing returns or taking IMS actions.</p>
    </div>
  );
}
